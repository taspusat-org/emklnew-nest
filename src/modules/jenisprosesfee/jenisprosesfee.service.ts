import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { RedisService } from 'src/common/redis/redis.service';
import {
  calculateItemIndex,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { LocksService } from '../locks/locks.service';
import { GlobalService } from '../global/global.service';
import { dbMssql } from 'src/common/utils/db';
import * as fs from 'fs';
import * as path from 'path';
import { Workbook, Column } from 'exceljs';
import { Knex } from 'knex';

@Injectable()
export class JenisprosesfeeService {
  private readonly logger = new Logger(JenisprosesfeeService.name);
  // Nama tabel — dipakai untuk query SQL, redis key & logtrail namatabel.
  // Frontend membaca redis `jenisprosesfee-page-<n>`, jadi JANGAN diubah.
  private readonly tableName = 'jenisprosesfee';
  // SEMUA pembacaan lewat view ini — text & memo status aktif sudah ikut di
  // dalamnya, jadi service tidak merakit join-nya sendiri lagi. Tulis (insert /
  // update / delete) tetap ke tableName. Pola yang sama dengan vtrado.
  private readonly viewName = 'vjenisprosesfee';
  constructor(
    // Inject wrapper RedisService (BUKAN raw 'REDIS_CLIENT'). Wrapper membungkus
    // set/get/del dengan try/catch → cache bersifat best-effort: saat Redis mati,
    // create/update tetap sukses (lanjut tanpa cache) alih-alih gagal 500 "Stream
    // isn't writeable and enableOfflineQueue options is false". Raw client dengan
    // enableOfflineQueue:false akan langsung reject saat koneksi putus.
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly globalService: GlobalService,
    private readonly logTrailService: LogtrailService,
  ) {}

  // Deteksi pelanggaran FOREIGN KEY. jenisprosesfee.statusaktif punya FK ke
  // parameter, dan marketingprosesfee punya FK ke jenisprosesfee.id. Tanpa ini,
  // FK violation jadi 500 generik tanpa pesan yang jelas.
  private isForeignKeyError(error: any): boolean {
    return (
      error?.code === '23503' ||
      error?.number === 547 ||
      error?.originalError?.info?.number === 547 ||
      /foreign key constraint|REFERENCE constraint|conflicted with the .*constraint/i.test(
        error?.message ?? '',
      )
    );
  }

  // Satu pintu baca: findAll, count, dan perhitungan posisi memakai builder
  // yang sama supaya filter & sort-nya tidak pernah berbeda.
  private baseQuery(trx: any) {
    return trx(`${this.viewName} as u`);
  }

  private applyFilters(
    qb: any,
    filters: Record<string, any>,
    search?: string,
  ): void {
    const excludeSearchKeys: string[] = [];

    const searchFields = Object.keys(filters || {}).filter(
      (k) => !excludeSearchKeys.includes(k),
    );
    const dateFields = ['created_at', 'updated_at'];

    if (search && filters && Object.keys(filters).length > 0) {
      const sanitizedValue = escapeLike(String(search).trim());
      qb.where((query) => {
        searchFields.forEach((field) => {
          if (dateFields.includes(field)) {
            query.orWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
              field,
              `%${escapeLike(sanitizedValue)}%`,
            ]);
          } else if (field === 'statusaktif') {
            // Cari berdasarkan teks status aktif, bukan id UUID.
            query.orWhere(
              'u.statusaktif_text',
              'ilike',
              `%${escapeLike(sanitizedValue)}%`,
            );
          } else {
            query.orWhere(
              `u.${field}`,
              'ilike',
              `%${escapeLike(sanitizedValue)}%`,
            );
          }
        });
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      if (excludeSearchKeys.includes(key)) return;
      if (rawValue === null || rawValue === undefined || rawValue === '')
        return;

      const nilaiMentah = String(rawValue);
      const sanitizedValue = escapeLike(nilaiMentah);
      if (dateFields.includes(key)) {
        qb.andWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
          key,
          `%${escapeLike(sanitizedValue)}%`,
        ]);
      } else if (key === 'statusaktif') {
        // Filter status aktif memakai id parameter (exact match).
        qb.andWhere('u.statusaktif', nilaiMentah);
      } else {
        qb.andWhere(`u.${key}`, 'ilike', `%${escapeLike(sanitizedValue)}%`);
      }
    });
  }

  private buildInsertData(dto: any, uuid?: string): Record<string, any> {
    // Hanya nama & keterangan yang di-uppercase. statusaktif adalah id parameter
    // (varchar UUID) — JANGAN diubah-ubah casing-nya.
    return {
      id: uuid ? uuid : dto.id, // id (uuidV7)
      nama: dto.nama ? dto.nama.toUpperCase() : null,
      keterangan: dto.keterangan ? dto.keterangan.toUpperCase() : null,
      statusaktif: dto.statusaktif,
      modifiedby: dto.modifiedby,
      created_at: dto.created_at || this.utilsService.getTime(),
      updated_at: dto.updated_at || this.utilsService.getTime(),
    };
  }

  private resolvePositionOrder(
    sortBy: string,
    sortDirection: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
    switch (sortBy) {
      case 'statusaktif':
        return { col: 'statusaktif_text', dir };
      default:
        return { col: sortBy, dir };
    }
  }

  /**
   * Predikat "baris ini dan semua yang ada DI ATASNYA" untuk menghitung posisi.
   *
   * Harus mencerminkan urutan findAll PERSIS, termasuk tiebreaker `id`:
   * membandingkan kolom urut saja menaruh baris di UJUNG blok kembarnya —
   * fokus setelah simpan lalu meleset sejauh jumlah kembarannya.
   *
   * NULL ikut aturan PostgreSQL: ASC menaruhnya paling bawah, DESC paling atas.
   */
  private posisiPredikat(
    qb: any,
    col: string,
    dir: 'asc' | 'desc',
    nilaiNull: boolean,
    nilai: () => any,
    id: string,
  ): void {
    const sebelum = dir === 'desc' ? '>' : '<';

    if (nilaiNull) {
      // Baris NULL: di ASC semua baris berisi ada di atasnya, di DESC tidak.
      if (dir === 'asc') qb.whereNotNull(col);
      qb.orWhere((q: any) => q.whereNull(col).andWhere('u.id', '<=', id));
      return;
    }

    qb.where(col, sebelum, nilai()).orWhere((q: any) =>
      q.where(col, '=', nilai()).andWhere('u.id', '<=', id),
    );
    // DESC: baris NULL ada di ATAS baris berisi, jadi ikut dihitung.
    if (dir === 'desc') qb.orWhereNull(col);
  }

  /**
   * Nilai kolom urut untuk satu baris, sebagai SUBQUERY — bukan nilai yang
   * dibawa bolak-balik lewat JS.
   *
   * `created_at`/`updated_at` bertipe timestamptz: driver memulangkannya
   * sebagai Date (mikrodetik terpotong) dan knex mengirimnya kembali sebagai
   * teks tanpa offset, yang ditafsirkan pakai TimeZone server. Jadi
   * `kolom = nilai` tidak pernah cocok, blok kembarnya tidak ikut terhitung,
   * dan tiap edit mendarat di halaman yang sama terus walau barisnya beda.
   */
  private nilaiPosisi(trx: any, col: string, id: string) {
    return this.baseQuery(trx)
      .select({ v: trx.raw(`u.${col}`) })
      .where('u.id', id)
      .limit(1);
  }

  async create(createJenisprosesfeeDto: any, trx: any) {
    try {
      const {
        sortBy = 'nama',
        sortDirection = 'asc',
        filters,
        search,
        page,
        limit,
      } = createJenisprosesfeeDto;

      const uuid = await uuidV7(trx);

      const insertData = this.buildInsertData(createJenisprosesfeeDto, uuid);
      await trx(this.tableName).insert(insertData);
      // id varchar UUID (bukan auto-increment) → orderBy('id','desc').first()
      // TIDAK mengembalikan baris baru. Ambil langsung by uuid yang baru
      // di-generate & insert, dari view supaya kolom turunannya ikut.
      const newItem = await trx(this.viewName).where('id', uuid).first();

      const existingData = await this.baseQuery(trx)
        .select('u.*')
        .where('u.id', uuid)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();

      // 3. Hitung posisi & total dengan filter yang sama
      let posisi: number;
      let totalItems: number;

      // totalItems selalu dihitung dengan filter — fix bug utama
      const totalRecords = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      totalItems = Number(totalRecords?.total ?? 0);

      if (existingData) {
        // Hitung posisi memakai kolom & arah yang SAMA dengan urutan tampil grid
        // (findAll). Untuk kolom status, bandingkan nilai TEKS dari view,
        // bukan id UUID — supaya fokus baris setelah simpan tepat.
        const { col: posCol, dir: posDir } = this.resolvePositionOrder(
          sortBy,
          sortDirection,
        );
        const resultposition = await this.baseQuery(trx)
          .count('* as posisi')
          .where((qb) =>
            this.posisiPredikat(
              qb,
              posCol,
              posDir,
              existingData[posCol] === null ||
                existingData[posCol] === undefined,
              () => this.nilaiPosisi(trx, posCol, existingData.id),
              existingData.id,
            ),
          )
          .modify((qb) => this.applyFilters(qb, filters, search))
          .first();

        posisi = Number(resultposition?.posisi ?? 0);
      } else {
        posisi = 1;
      }

      // 4. Pagination
      const pageNumber = Math.ceil(posisi / limit);
      const totalPages = Math.ceil(totalItems / limit);
      const fetchedPages = getFetchedPages(pageNumber, totalPages);

      const startPage = fetchedPages[0];
      const endPage = fetchedPages[fetchedPages.length - 1];
      const customOffset = (startPage - 1) * limit;
      const totalDataNeeded = (endPage - startPage + 1) * limit;

      // 5. Fetch sekali, split di memory
      const result = await this.findAll(
        {
          search: search || '',
          filters: filters || {},
          pagination: { page: startPage, limit: totalDataNeeded, customOffset },
          sort: {
            sortBy,
            sortDirection: String(sortDirection).toLowerCase() as
              | 'asc'
              | 'desc',
          },
          isLookUp: false,
          useCustomOffset: true,
        },
        trx,
      );

      const allFetchedData = result?.data ?? [];
      const pagedData: Record<number, any[]> = {};
      let dataIndex = 0;
      fetchedPages.forEach((pageNum) => {
        pagedData[pageNum] = allFetchedData.slice(dataIndex, dataIndex + limit);
        dataIndex += limit;
      });

      const itemIndex = calculateItemIndex(Number(posisi), fetchedPages, limit);

      // 6. Side-effects
      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD JENIS PROSES FEE',
          idtrans: newItem.id,
          nobuktitrans: newItem.id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: newItem.modifiedby,
        },
        trx,
      );

      // Cache halaman ini cuma titipan: tidak ada pembaca `<tabel>-page-<n>` di
      // backend, grid memakai `pagedData` dari respons ini. `REDIS_CLIENT` itu
      // instance ioredis mentah (lihat redis.module.ts) — BUKAN RedisService
      // yang menelan error — jadi tanpa try/catch, Redis yang menolak tulis
      // (mis. MISCONF saat bgsave gagal) menggagalkan SIMPAN yang sudah berhasil
      // dan me-rollback transaksinya.
      try {
        await this.redisService.set(
          `${this.tableName}-page-${pageNumber}`,
          JSON.stringify(allFetchedData),
        );
      } catch (error) {
        console.error('Gagal menulis cache halaman grid (diabaikan):', error);
      }

      return {
        newItem,
        itemIndex: itemIndex.zeroBasedIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (this.isForeignKeyError(error)) {
        // 400, bukan 409: statusaktif yang tidak ada di tabel parameter adalah
        // isian yang salah, bentuknya disamakan dengan issue zod supaya form
        // bisa menempelkan pesannya ke field yang bersangkutan.
        throw new BadRequestException([
          { path: ['statusaktif'], message: 'Status Aktif tidak valid' },
        ]);
      }
      throw new Error(`Error creating jenis proses fee: ${error.message}`);
    }
  }

  /**
   * Query baris laporan/export: kolomnya sama dengan findAll supaya
   * LaporanJenisProsesFee.mrt menerima bentuk data yang sama.
   */
  buildExportQuery(
    {
      search,
      filters,
      sort,
    }: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    db: any,
  ) {
    const safeFilters = filters || {};
    const sortBy = sort?.sortBy || 'nama';
    const sortDirection =
      sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

    const query = this.baseQuery(db)
      .select([
        'u.id as id',
        'u.nama',
        'u.keterangan',
        'u.statusaktif',
        'u.modifiedby',
        db.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        db.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
        'u.statusaktif_memo as memo',
        'u.statusaktif_text as text',
        'u.statusaktif_text',
      ])
      .modify((qb: any) => this.applyFilters(qb, safeFilters, search));

    if (sortBy === 'statusaktif') {
      // IKUT sortDirection. Dulu 'asc' di-hardcode, jadi klik header STATUS
      // AKTIF untuk urutan turun tidak mengubah apa pun.
      query.orderBy('u.statusaktif_text', sortDirection);
    } else {
      query.orderBy(`u.${sortBy}`, sortDirection);
    }
    if (sortBy !== 'id') {
      query.orderBy('u.id', 'asc');
    }

    return query;
  }

  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: any,
  ): Promise<number> {
    const result = await this.baseQuery(db)
      .count('u.id as total')
      .modify((qb: any) => this.applyFilters(qb, filters || {}, search))
      .first();

    return Number(result?.total ?? 0);
  }

  /** Definisi sheet export — dipakai jalur background (streaming). */
  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN JENIS PROSES FEE',
      'Data Export',
    ],
    headers: [
      'NO.',
      'NAMA',
      'KETERANGAN',
      'STATUS AKTIF',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    // Mode streaming tidak bisa auto-fit, jadi lebarnya ditetapkan di sini.
    columnWidths: [5, 30, 30, 20, 20, 22, 22],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nama,
      row.keterangan,
      row.statusaktif_text,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  /**
   * Data LaporanJenisProsesFee.mrt: baris yang lolos filter & sort grid,
   * ditambah kolom cetak yang dibaca bagian header template.
   */
  async loadReportData(
    params: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: any,
  ) {
    const rows = await this.buildExportQuery(params, db);

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return rows.map((row: any) => ({
      ...row,
      judullaporan: judullaporan ?? 'Laporan Jenis Proses Fee',
      usercetak: username,
      tglcetak,
      judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  async findAll(
    {
      search,
      filters,
      pagination,
      sort,
      isLookUp,
      useCustomOffset,
    }: FindAllParams,
    trx: Knex.Transaction,
  ) {
    try {
      const { page = 1, limit = 0, customOffset } = pagination ?? {};

      const sortBy = sort?.sortBy || 'nama';
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
      const safeFilters = filters || {};

      // Count dengan filter yang sama (fix: dulu count seluruh tabel tanpa
      // filter → totalPages salah saat filtering).
      const countResult = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, safeFilters, search))
        .first();
      const total = Number(countResult?.total ?? 0);

      // Lookup dengan data banyak tidak dikirimi barisnya: frontend otomatis
      // pindah ke pencarian server-side (lihat vtrado/trado.service).
      if (isLookUp && total > 500) {
        return {
          data: [],
          type: 'json',
          total,
          pagination: {
            currentPage: 1,
            totalPages: 0,
            totalItems: total,
            itemsPerPage: 0,
          },
        };
      }

      // Data + kolom turunan (text/memo status aktif) — sudah ada di view
      const query = this.baseQuery(trx).select([
        'u.id as id',
        'u.nama',
        'u.keterangan',
        'u.statusaktif',
        'u.modifiedby',
        trx.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        trx.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
        'u.statusaktif_memo as memo',
        'u.statusaktif_text as text',
        'u.statusaktif_text',
        'u.statusaktif_memo',
        'u.info',
      ]);

      query.modify((qb) => this.applyFilters(qb, safeFilters, search));

      if (sortBy === 'statusaktif') {
        // IKUT sortDirection, lihat catatan di buildExportQuery.
        query.orderBy('u.statusaktif_text', sortDirection);
      } else {
        query.orderBy(`u.${sortBy}`, sortDirection);
      }
      // Tiebreaker: nama bisa kembar. Tanpa urutan total, offset/limit bisa
      // memulangkan baris yang SAMA di dua halaman — grid lazy load lalu
      // merakit dua baris berkunci sama dan satu baris lain hilang diam-diam.
      if (sortBy !== 'id') {
        query.orderBy('u.id', 'asc');
      }

      const offset =
        useCustomOffset === true && customOffset !== undefined
          ? customOffset
          : (page - 1) * limit;

      if (limit > 0) {
        query.offset(offset).limit(limit);
      }

      const data = await query;
      const totalPages = Math.ceil(total / limit);
      const responseType = total > 500 ? 'json' : 'local';

      return {
        data,
        type: responseType,
        total,
        pagination: {
          currentPage: Number(page),
          totalPages,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error('Error fetching jenis proses fee data', error?.stack);
      throw new InternalServerErrorException(
        'Failed to fetch jenis proses fee data',
      );
    }
  }

  async findAllByIds(ids: { id: string }[]) {
    try {
      const idList = ids.map((item) => item.id);

      const query = dbMssql(`${this.viewName} as u`)
        .select([
          'u.id as id',
          'u.nama',
          'u.keterangan',
          'u.statusaktif',
          'u.modifiedby',
          dbMssql.raw(
            "TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
          ),
          dbMssql.raw(
            "TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
          ),
          'u.statusaktif_memo as memo',
          'u.statusaktif_text as text',
        ])
        .whereIn('u.id', idList)
        .orderBy('u.nama', 'ASC');

      const data = await query;

      return data;
    } catch (error) {
      console.error('Error fetching data:', error);
      throw new Error('Failed to fetch data');
    }
  }

  async getById(id: string, trx: any) {
    try {
      const result = await trx(this.viewName).where('id', id).first();

      if (!result) {
        throw new Error('Data not found');
      }

      return result;
    } catch (error) {
      console.error('Error fetching data by id:', error);
      throw new Error('Failed to fetch data by id');
    }
  }

  async update(id: string, data: any, trx: any) {
    try {
      const existedData = await trx(this.tableName).where('id', id).first();

      if (!existedData) {
        throw new NotFoundException('DATA JENIS PROSES FEE TIDAK DITEMUKAN.');
      }

      const {
        sortBy = 'nama',
        sortDirection = 'asc',
        filters,
        search,
        limit: limitMentah,
      } = data;
      // limit WAJIB angka: dari query string isinya string ('50'), dan
      // `dataIndex += limit` lalu menyambung teks ('0' + '50' = '050')
      // sehingga itemIndex ngaco. Tanpa limit sama sekali, pageNumber jadi NaN.
      const limit = Number(limitMentah) > 0 ? Number(limitMentah) : 50;

      // Bangun payload update — uppercase hanya nama & keterangan. JANGAN ikut
      // menulis created_at (akan reset tanggal dibuat setiap edit).
      const insertData: Record<string, any> = {
        nama: data.nama ? data.nama.toUpperCase() : null,
        keterangan: data.keterangan ? data.keterangan.toUpperCase() : null,
        statusaktif: data.statusaktif,
        modifiedby: data.modifiedby,
      };

      const hasChanges = this.utilsService.hasChanges(insertData, existedData);

      if (hasChanges) {
        insertData.updated_at = this.utilsService.getTime();
        await trx(this.tableName).where('id', id).update(insertData);
      }

      // Baris yang SUDAH diperbarui, dibaca ulang dari view — sama seperti
      // create mengambil newItem by uuid. Tanpa filter supaya tetap ketemu
      // walau hasil edit tidak lagi cocok dengan filter yang aktif.
      const updatedItem = await trx(this.viewName).where('id', id).first();

      const existingData = await this.baseQuery(trx)
        .select('u.*')
        .where('u.id', id)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();

      // 3. Hitung posisi & total dengan filter yang sama
      let posisi: number;
      let totalItems: number;

      const totalRecords = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      totalItems = Number(totalRecords?.total ?? 0);

      if (existingData) {
        const { col: posCol, dir: posDir } = this.resolvePositionOrder(
          sortBy,
          sortDirection,
        );
        const resultposition = await this.baseQuery(trx)
          .count('* as posisi')
          .where((qb) =>
            this.posisiPredikat(
              qb,
              posCol,
              posDir,
              existingData[posCol] === null ||
                existingData[posCol] === undefined,
              () => this.nilaiPosisi(trx, posCol, existingData.id),
              existingData.id,
            ),
          )
          .modify((qb) => this.applyFilters(qb, filters, search))
          .first();

        posisi = Number(resultposition?.posisi ?? 0);
      } else {
        posisi = 1;
      }

      // 4. Pagination
      const pageNumber = Math.ceil(posisi / limit);
      const totalPages = Math.ceil(totalItems / limit);
      const fetchedPages = getFetchedPages(pageNumber, totalPages);

      const startPage = fetchedPages[0];
      const endPage = fetchedPages[fetchedPages.length - 1];
      const customOffset = (startPage - 1) * limit;
      const totalDataNeeded = (endPage - startPage + 1) * limit;

      // 5. Fetch sekali, split di memory
      const result = await this.findAll(
        {
          search: search || '',
          filters: filters || {},
          pagination: { page: startPage, limit: totalDataNeeded, customOffset },
          sort: {
            sortBy,
            sortDirection: String(sortDirection).toLowerCase() as
              | 'asc'
              | 'desc',
          },
          isLookUp: false,
          useCustomOffset: true,
        },
        trx,
      );

      const allFetchedData = result?.data ?? [];
      const pagedData: Record<number, any[]> = {};
      let dataIndex = 0;
      fetchedPages.forEach((pageNum) => {
        pagedData[pageNum] = allFetchedData.slice(dataIndex, dataIndex + limit);
        dataIndex += limit;
      });

      const itemIndex = calculateItemIndex(Number(posisi), fetchedPages, limit);
      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT JENIS PROSES FEE',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(data),
          modifiedby: data.modifiedby,
        },
        trx,
      );

      // Cache halaman ini cuma titipan: tidak ada pembaca `<tabel>-page-<n>` di
      // backend, grid memakai `pagedData` dari respons ini. `REDIS_CLIENT` itu
      // instance ioredis mentah (lihat redis.module.ts) — BUKAN RedisService
      // yang menelan error — jadi tanpa try/catch, Redis yang menolak tulis
      // (mis. MISCONF saat bgsave gagal) menggagalkan SIMPAN yang sudah berhasil
      // dan me-rollback transaksinya.
      try {
        await this.redisService.set(
          `${this.tableName}-page-${pageNumber}`,
          JSON.stringify(allFetchedData),
        );
      } catch (error) {
        console.error('Gagal menulis cache halaman grid (diabaikan):', error);
      }
      return {
        updatedItem,
        itemIndex: itemIndex.zeroBasedIndex < 0 ? 0 : itemIndex.zeroBasedIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      console.error('Error updating jenis proses fee:', error);
      if (error instanceof HttpException) throw error;
      if (this.isForeignKeyError(error)) {
        // 400, bukan 409: statusaktif yang tidak ada di tabel parameter adalah
        // isian yang salah, bentuknya disamakan dengan issue zod supaya form
        // bisa menempelkan pesannya ke field yang bersangkutan.
        throw new BadRequestException([
          { path: ['statusaktif'], message: 'Status Aktif tidak valid' },
        ]);
      }
      throw new Error('Failed to update jenis proses fee');
    }
  }

  async delete(id: string, trx: any, modifiedby: string) {
    try {
      // `lockAndDestroy` memulangkan `true` kalau barisnya tidak ada, bukan
      // error — tanpa cek ini DELETE id asing dijawab 200 "berhasil".
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException('DATA JENIS PROSES FEE TIDAK DITEMUKAN.');
      }

      const deletedData = await this.utilsService.lockAndDestroy(
        id,
        this.tableName,
        'id',
        trx,
      );

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE JENIS PROSES FEE',
          idtrans: deletedData.id,
          nobuktitrans: deletedData.id,
          aksi: 'DELETE',
          datajson: JSON.stringify(deletedData),
          modifiedby: modifiedby,
        },
        trx,
      );

      return { status: 200, message: 'Data deleted successfully', deletedData };
    } catch (error) {
      console.error('Error deleting data:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      if (this.isForeignKeyError(error)) {
        throw new ConflictException(
          'Jenis proses fee tidak dapat dihapus karena sudah digunakan pada transaksi lain.',
        );
      }
      throw new InternalServerErrorException('Failed to delete data');
    }
  }

  async checkValidasi(aksi: string, value: any, editedby: any, trx: any) {
    try {
      if (aksi === 'EDIT') {
        const forceEdit = await this.locksService.forceEdit(
          this.tableName,
          value,
          editedby,
          trx,
        );

        return forceEdit;
      } else if (aksi === 'DELETE') {
        const validasi = await this.globalService.checkUsed(
          'marketingprosesfee',
          'jenisprosesfee_id',
          value,
          trx,
        );

        return validasi;
      }
    } catch (error) {
      console.error('Error di checkValidasi:', error);
      throw new InternalServerErrorException('Failed to check validation');
    }
  }

  async exportToExcel(data: any[]) {
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet('Data Export');

    worksheet.mergeCells('A1:D1');
    worksheet.mergeCells('A2:D2');
    worksheet.mergeCells('A3:D3');
    worksheet.getCell('A1').value = 'PT. TRANSPORINDO AGUNG SEJAHTERA';
    worksheet.getCell('A2').value = 'LAPORAN JENIS PROSES FEE';
    worksheet.getCell('A3').value = 'Data Export';
    ['A1', 'A2', 'A3'].forEach((cellKey, i) => {
      worksheet.getCell(cellKey).alignment = {
        horizontal: 'center',
        vertical: 'middle',
      };
      worksheet.getCell(cellKey).font = {
        name: 'Tahoma',
        size: i === 0 ? 14 : 10,
        bold: true,
      };
    });

    const headers = ['NO.', 'NAMA', 'KETERANGAN', 'STATUS AKTIF'];

    headers.forEach((header, index) => {
      const cell = worksheet.getCell(5, index + 1);
      cell.value = header;
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFF00' },
      };
      cell.font = { bold: true, name: 'Tahoma', size: 10 };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin' },
        left: { style: 'thin' },
        bottom: { style: 'thin' },
        right: { style: 'thin' },
      };
    });

    data.forEach((row, rowIndex) => {
      const currentRow = rowIndex + 6;
      const rowValues = [rowIndex + 1, row.nama, row.keterangan, row.text];
      rowValues.forEach((value, colIndex) => {
        const cell = worksheet.getCell(currentRow, colIndex + 1);
        cell.value = value ?? '';
        cell.font = { name: 'Tahoma', size: 10 };
        cell.alignment = {
          horizontal: colIndex === 0 ? 'right' : 'left',
          vertical: 'middle',
        };
        cell.border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' },
        };
      });
    });

    worksheet.columns
      .filter((c): c is Column => !!c)
      .forEach((col) => {
        let maxLength = 0;
        col.eachCell({ includeEmpty: true }, (cell) => {
          const cellValue = cell.value ? cell.value.toString() : '';
          maxLength = Math.max(maxLength, cellValue.length);
        });
        col.width = maxLength + 2;
      });

    worksheet.getColumn(1).width = 6;
    worksheet.getColumn(4).width = 20;

    const tempDir = path.resolve(process.cwd(), 'tmp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const tempFilePath = path.resolve(
      tempDir,
      `laporan_jenis_proses_fee_${Date.now()}.xlsx`,
    );
    await workbook.xlsx.writeFile(tempFilePath);

    return tempFilePath;
  }
}
