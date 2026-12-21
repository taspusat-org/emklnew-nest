import { HttpException, Injectable, Logger } from '@nestjs/common';
import { CreatePengeluarandetailDto } from './dto/create-pengeluarandetail.dto';
import { UpdatePengeluarandetailDto } from './dto/update-pengeluarandetail.dto';
// `tandatanya` tidak lagi dipakai: kolom `link` sekarang dibangun di dalam
// view vpengeluarandetail, bukan di query knex.
import { escapeLike, withUuidV7, UtilsService } from 'src/utils/utils.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { FindAllParams } from 'src/common/interfaces/all.interface';

@Injectable()
export class PengeluarandetailService {
  private readonly tableName = 'pengeluarandetail';
  // Baca lewat view (lihat create-vpengeluarandetail-pg.sql), tulis lewat tabel
  // base — pola yang sama dengan alatbayar (valatbayar) dan pengeluaranheader
  // (vpengeluaranheader). View sudah memuat coadebet_text & link sehingga
  // findAll tidak perlu JOIN + membangun link di tiap request; itu syarat agar
  // windowed pagination (grid menarik 5 halaman sekaligus) tetap murah.
  private readonly viewName = 'vpengeluarandetail';
  constructor(
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}
  private readonly logger = new Logger(PengeluarandetailService.name);
  async create(details: any, id: any = 0, trx: any = null) {
    // Rewrite Postgres: TANPA temp table + OPENJSON. OPENJSON adalah fungsi SQL
    // Server (tak ada di PG), dan jsonExtract memakai jsonb_path_query yang
    // mengembalikan jsonb ber-quote (korupsi nilai). Upsert langsung dari array
    // JS: update per-baris existing, hapus baris yang tak dikirim (whereNotIn),
    // insert baris baru dgn withUuidV7. Nilai diambil langsung dari objek JS.
    const time = this.utilsService.getTime();
    const logData: any[] = [];

    // nominal & dpp bertipe numeric. Grid mengirimnya lewat InputCurrency sebagai
    // string ter-format ("100,000.00"); koma ribuan ditolak PG dengan 22P02
    // invalid input syntax for type numeric. Kosong → null (kolom nullable).
    const toNumeric = (value: any): number | null => {
      if (value === null || value === undefined || value === '') return null;
      if (typeof value === 'number')
        return Number.isFinite(value) ? value : null;
      const parsed = parseFloat(String(value).replace(/[^0-9.-]/g, ''));
      return Number.isNaN(parsed) ? null : parsed;
    };

    if (details.length === 0) {
      await trx(this.tableName).delete().where('pengeluaran_id', id);
      return;
    }

    const existingRows: any[] = []; // baris dgn id nyata (bukan '0'/kosong)
    const newRows: any[] = [];

    for (const data of details) {
      data.nominal = toNumeric(data.nominal);
      data.dpp = toNumeric(data.dpp);
      const isNew = !data.id || String(data.id) === '0';
      if (!isNew) {
        const existingData = await trx(this.tableName)
          .where('id', data.id)
          .first();
        if (existingData) {
          data.created_at = existingData.created_at;
          data.updated_at = existingData.updated_at;
          if (this.utilsService.hasChanges(data, existingData)) {
            data.updated_at = time;
            data.aksi = 'UPDATE';
          } else {
            data.aksi = 'NO UPDATE';
          }
        } else {
          data.aksi = 'NO UPDATE';
        }
        existingRows.push(data);
      } else {
        data.created_at = time;
        data.updated_at = time;
        data.aksi = 'CREATE';
        newRows.push(data);
      }
      logData.push({ ...data, created_at: time });
    }

    // UPDATE baris existing (per baris). coadebet & nobukti sengaja TIDAK diubah
    // agar sama persis dgn perilaku lama (UPDATE JOIN meng-set coadebet ke nilai
    // sendiri dan tidak menyertakan nobukti).
    let updatedData: any = null;
    for (const row of existingRows) {
      const res = await trx(this.tableName)
        .where('id', row.id)
        .update({
          keterangan: row.keterangan,
          nominal: row.nominal,
          dpp: row.dpp,
          transaksibiaya_nobukti: row.transaksibiaya_nobukti,
          transaksilain_nobukti: row.transaksilain_nobukti,
          noinvoiceemkl: row.noinvoiceemkl,
          tglinvoiceemkl: row.tglinvoiceemkl,
          nofakturpajakemkl: row.nofakturpajakemkl,
          perioderefund: row.perioderefund,
          pengeluaranemklheader_nobukti: row.pengeluaranemklheader_nobukti,
          penerimaanemklheader_nobukti: row.penerimaanemklheader_nobukti,
          info: row.info,
          modifiedby: row.modifiedby,
          kasgantung_nobukti: row.kasgantung_nobukti,
          pengeluaran_id: row.pengeluaran_id ?? id,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })
        .returning('*');
      if (res && res[0]) updatedData = res[0];
    }

    // Baris di DB (pengeluaran_id = id) yang tak dikirim lagi → log DELETE, hapus.
    const incomingIds = existingRows.map((r) => r.id);
    const getDeleted = await trx(this.tableName)
      .where('pengeluaran_id', id)
      .modify((qb: any) => {
        if (incomingIds.length) qb.whereNotIn('id', incomingIds);
      })
      .select('*');
    const pushToLogWithAction = getDeleted.map((entry: any) => ({
      ...entry,
      aksi: 'DELETE',
    }));
    const finalData = logData.concat(pushToLogWithAction);

    await trx(this.tableName)
      .where('pengeluaran_id', id)
      .modify((qb: any) => {
        if (incomingIds.length) qb.whereNotIn('id', incomingIds);
      })
      .del();

    // INSERT baris baru dgn uuid v7.
    let insertedData: any = null;
    if (newRows.length > 0) {
      const toInsert = newRows.map((r: any) => ({
        coadebet: r.coadebet,
        nobukti: r.nobukti,
        keterangan: r.keterangan,
        nominal: r.nominal,
        dpp: r.dpp,
        transaksibiaya_nobukti: r.transaksibiaya_nobukti,
        transaksilain_nobukti: r.transaksilain_nobukti,
        noinvoiceemkl: r.noinvoiceemkl,
        tglinvoiceemkl: r.tglinvoiceemkl,
        nofakturpajakemkl: r.nofakturpajakemkl,
        perioderefund: r.perioderefund,
        pengeluaranemklheader_nobukti: r.pengeluaranemklheader_nobukti,
        penerimaanemklheader_nobukti: r.penerimaanemklheader_nobukti,
        info: r.info,
        modifiedby: r.modifiedby,
        kasgantung_nobukti: r.kasgantung_nobukti,
        pengeluaran_id: id,
        created_at: r.created_at,
        updated_at: r.updated_at,
      }));
      insertedData = await trx(this.tableName)
        .insert(await withUuidV7(trx, toInsert))
        .returning('*')
        .then((result: any) => result[0]);
    }

    await this.logTrailService.create(
      {
        namatabel: this.tableName,
        postingdari: 'PENGELUARAN HEADER',
        idtrans: id,
        nobuktitrans: id,
        aksi: 'EDIT',
        datajson: JSON.stringify(finalData),
        modifiedby: details[0].modifiedby || 'unknown',
      },
      trx,
    );

    return updatedData || insertedData;
  }

  private applyFilters(
    qb: any,
    filters: Record<string, any>,
    search?: string,
  ): void {
    // nobukti sengaja diurus terpisah (exact match) oleh pemanggil.
    const excludeSearchKeys = ['pengeluaran_id', 'coadebet', 'nobukti'];

    const searchFields = Object.keys(filters || {}).filter(
      (k) => !excludeSearchKeys.includes(k),
    );

    if (search) {
      const sanitizedValue = String(search).trim();

      qb.where((query: any) => {
        searchFields.forEach((field) => {
          if (['created_at', 'updated_at'].includes(field)) {
            query.orWhereRaw("TO_CHAR(p.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
              field,
              `%${escapeLike(sanitizedValue)}%`,
            ]);
          } else if (field === 'tglinvoiceemkl') {
            // Bertipe date dan di select diformat 'DD-MM-YYYY'; pakai format
            // yang sama supaya yang dicari = yang tampil di grid.
            query.orWhereRaw(
              "TO_CHAR(p.tglinvoiceemkl, 'DD-MM-YYYY') ilike ?",
              [`%${escapeLike(sanitizedValue)}%`],
            );
          } else if (field === 'nominal' || field === 'dpp') {
            // Bertipe numeric: wajib cast ke text dulu. `like` langsung ke
            // kolom numeric bikin "operator does not exist: numeric ~~ unknown".
            query.orWhereRaw('p.??::text like ?', [
              field,
              `%${escapeLike(sanitizedValue)}%`,
            ]);
          } else {
            query.orWhere(
              `p.${field}`,
              'ilike',
              `%${escapeLike(sanitizedValue)}%`,
            );
          }
        });
      });
    }

    for (const [key, value] of Object.entries(filters || {})) {
      if (key === 'pengeluaran_nobukti' || excludeSearchKeys.includes(key)) {
        continue;
      }
      if (value === null || value === undefined || value === '') continue;

      const sanitizedValue = String(value);
      switch (key) {
        case 'tglinvoiceemkl_dari':
          qb.andWhere('p.tglinvoiceemkl', '>=', sanitizedValue);
          break;
        case 'tglinvoiceemkl_sampai':
          qb.andWhere('p.tglinvoiceemkl', '<=', sanitizedValue);
          break;
        case 'tglinvoiceemkl':
          qb.andWhereRaw("TO_CHAR(p.tglinvoiceemkl, 'DD-MM-YYYY') ilike ?", [
            `%${escapeLike(sanitizedValue)}%`,
          ]);
          break;
        case 'created_at':
        case 'updated_at':
          qb.andWhereRaw("TO_CHAR(p.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
            key,
            `%${escapeLike(sanitizedValue)}%`,
          ]);
          break;
        case 'nominal':
        case 'dpp':
          qb.andWhereRaw('p.??::text like ?', [
            key,
            `%${escapeLike(sanitizedValue)}%`,
          ]);
          break;
        default:
          qb.andWhere(`p.${key}`, 'ilike', `%${escapeLike(sanitizedValue)}%`);
      }
    }
  }

  async findAll(
    { search, filters, pagination, sort, useCustomOffset }: FindAllParams,
    trx: any,
  ) {
    const { page = 1, limit = 0, customOffset } = pagination ?? {};

    if (!filters?.nobukti) {
      // Bentuk balikan tetap lengkap (bukan cuma `{ data: [] }`) supaya grid
      // yang membaca pagination.totalItems saat header belum dipilih tidak
      // menemukan undefined lalu menghitung totalPages = NaN.
      return {
        status: false,
        message: 'No data found',
        data: [],
        type: 'local',
        total: 0,
        pagination: {
          currentPage: Number(page),
          totalPages: 0,
          totalItems: 0,
          itemsPerPage: Number(limit),
        },
      };
    }

    try {
      const safeFilters = filters || {};
      const sortBy = sort?.sortBy || 'nobukti';
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

      // COUNT dari view, bukan tabel base. Beda dgn alatbayar (yang bisa count
      // dari base karena filternya cuma menyentuh kolom base), di sini filter
      // grid boleh menyentuh coadebet_text — kolom turunan yang hanya ada di
      // view — sehingga count dari base akan meleset saat filter itu aktif.
      const countResult = await trx(`${this.viewName} as p`)
        .count('p.id as total')
        .where('p.nobukti', safeFilters.nobukti)
        .modify((qb: any) => this.applyFilters(qb, safeFilters, search))
        .first();
      const total = Number(countResult?.total ?? 0);

      const query = trx(`${this.viewName} as p`)
        .select(
          'p.id',
          'p.pengeluaran_id',
          'p.coadebet',
          'p.coadebet_text',
          'p.nobukti',
          'p.keterangan',
          'p.nominal',
          'p.dpp',
          'p.transaksibiaya_nobukti',
          'p.transaksilain_nobukti',
          'p.noinvoiceemkl',
          trx.raw("TO_CHAR(p.tglinvoiceemkl, 'DD-MM-YYYY') as tglinvoiceemkl"),
          'p.nofakturpajakemkl',
          'p.perioderefund',
          'p.pengeluaranemklheader_nobukti',
          'p.penerimaanemklheader_nobukti',
          'p.info',
          'p.modifiedby',
          trx.raw(
            "TO_CHAR(p.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
          ),
          trx.raw(
            "TO_CHAR(p.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
          ),
          'p.link',
        )
        .where('p.nobukti', safeFilters.nobukti);

      query.modify((qb: any) => this.applyFilters(qb, safeFilters, search));

      // Urutan HARUS deterministik: tanpa itu offset/limit bisa memulangkan
      // baris yang sama di dua halaman berbeda (atau melewatkan baris) saat
      // grid menggeser window.
      //
      // Dulu primary order-nya `created_at desc` dan sort dari grid cuma jadi
      // secondary — artinya klik header kolom praktis tidak berpengaruh. Lebih
      // buruk: seluruh detail satu bukti di-insert dalam satu batch sehingga
      // created_at-nya identik, jadi urutan akhirnya ditentukan urutan heap
      // Postgres yang berubah setiap kali ada UPDATE.
      //
      // Sekarang: sortBy dari grid jadi primary, lalu created_at (urutan input
      // antar batch), lalu id (PK, unik) sebagai tiebreaker terakhir supaya
      // urutan dijamin total dan stabil antar request.
      query.orderBy(`p.${sortBy}`, sortDirection);
      if (sortBy !== 'created_at') {
        query.orderBy('p.created_at', 'asc');
      }
      if (sortBy !== 'id') {
        query.orderBy('p.id', 'asc');
      }

      const offset =
        useCustomOffset === true && customOffset !== undefined
          ? customOffset
          : (Number(page) - 1) * Number(limit);

      // limit 0/undefined = ambil semua. Dipakai pemanggil non-grid yang butuh
      // seluruh detail satu bukti sekaligus (FormPengeluaran, total nominal di
      // laporan, exportToExcel di PengeluaranheaderService).
      if (Number(limit) > 0) {
        query.offset(offset).limit(Number(limit));
      }

      const data = await query;

      const totalPages =
        Number(limit) > 0 ? Math.ceil(total / Number(limit)) : 1;
      const responseType = total > 500 ? 'json' : 'local';

      if (!data.length) {
        this.logger.warn(`No Data found`);
      }

      return {
        status: data.length > 0,
        message:
          data.length > 0
            ? 'Pengeluaran Detail data fetched successfully'
            : 'No data found',
        data,
        type: responseType,
        total,
        pagination: {
          currentPage: Number(page),
          totalPages,
          totalItems: total,
          itemsPerPage: Number(limit),
        },
      };
    } catch (error) {
      // HttpException (400 validasi, 404 tidak ditemukan) WAJIB diteruskan
      // apa adanya; dibungkus ulang jadi 500 dan pesannya hilang.
      if (error instanceof HttpException) throw error;
      console.error('Error in findAll Pengeluaran Detail', error);
      throw new Error(error);
    }
  }

  findOne(id: string) {
    return `This action returns a #${id} pengeluarandetail`;
  }

  update(id: string, updatePengeluarandetailDto: UpdatePengeluarandetailDto) {
    return `This action updates a #${id} pengeluarandetail`;
  }

  remove(id: string) {
    return `This action removes a #${id} pengeluarandetail`;
  }
}
