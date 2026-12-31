import { HttpException, Injectable, Logger } from '@nestjs/common';
import { UpdatePenerimaanemkldetailDto } from './dto/update-penerimaanemkldetail.dto';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { escapeLike, withUuidV7, UtilsService } from 'src/utils/utils.service';

@Injectable()
export class PenerimaanemkldetailService {
  private readonly tableName = 'penerimaanemkldetail';
  constructor(
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}
  private readonly logger = new Logger(PenerimaanemkldetailService.name);

  private toNumeric(value: any): number {
    if (value === null || value === undefined || value === '') return 0;
    const angka = Number(String(value).replace(/,/g, ''));
    return Number.isFinite(angka) ? angka : 0;
  }

  // Kolom *_nobukti punya DEFAULT '' sekaligus foreign key, dan tidak ada
  // nobukti kosong di tabel induk. '' karena itu harus jadi NULL.
  private toNullableRef(value: any): string | null {
    if (value === null || value === undefined) return null;
    const teks = String(value).trim();
    return teks === '' ? null : teks;
  }

  async create(details: any, id: any = 0, trx: any = null) {
    const time = this.utilsService.getTime();
    const logData: any[] = [];

    if (!details || details.length === 0) {
      await trx(this.tableName).delete().where('penerimaanemklheader_id', id);
      return null;
    }

    const existingRows: any[] = []; // baris dgn id nyata (bukan '0'/kosong)
    const newRows: any[] = [];
    const idTerpakai = new Set<string>(
      details.map((row: any) => String(row.id ?? '0')),
    );

    for (const data of details) {
      data.nominal = this.toNumeric(data.nominal);
      // id yang tidak ada di tabel ikut jadi baris baru, supaya header tidak
      // tersimpan tanpa detail.
      let existingData: any = null;
      if (data.id && String(data.id) !== '0') {
        existingData = await trx(this.tableName).where('id', data.id).first();
      }

      // Form edit mengirim nomor urut daftar pinjaman, bukan id detail. Baris
      // dikenali lewat nomor pinjamannya (pola pengembaliankasgantungdetail).
      const nomorPinjaman = this.toNullableRef(data.pengeluaranemkl_nobukti);
      if (!existingData && nomorPinjaman) {
        existingData = await trx(this.tableName)
          .where('penerimaanemklheader_id', id)
          .where('pengeluaranemkl_nobukti', nomorPinjaman)
          .whereNotIn('id', [...idTerpakai])
          .first();
        if (existingData) {
          data.id = existingData.id;
          idTerpakai.add(String(existingData.id));
        }
      }

      if (existingData) {
        // Nomor pinjaman yang tidak dikirim berarti tidak diubah.
        data.pengeluaranemkl_nobukti ??= existingData.pengeluaranemkl_nobukti;
        data.created_at = existingData.created_at;
        data.updated_at = existingData.updated_at;
        if (this.utilsService.hasChanges(data, existingData)) {
          data.updated_at = time;
          data.aksi = 'UPDATE';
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

    // nobukti sengaja TIDAK ikut di-update: nomornya milik header dan tidak
    // pernah berubah dari sisi detail.
    let updatedData: any = null;
    for (const row of existingRows) {
      const res = await trx(this.tableName)
        .where('id', row.id)
        .update({
          keterangan: row.keterangan ?? null,
          nominal: row.nominal,
          pengeluaranemkl_nobukti: this.toNullableRef(
            row.pengeluaranemkl_nobukti,
          ),
          penerimaanemkl_nobukti: this.toNullableRef(
            row.penerimaanemkl_nobukti,
          ),
          karyawan_id: row.karyawan_id ?? null,
          info: row.info ?? null,
          modifiedby: row.modifiedby ?? '',
          penerimaanemklheader_id: row.penerimaanemklheader_id ?? id,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })
        .returning('*');
      if (res && res[0]) updatedData = res[0];
    }

    // Baris di DB dalam lingkup ini yang tak dikirim lagi -> log DELETE, hapus.
    const incomingIds = existingRows.map((r) => r.id);
    const getDeleted = await trx(this.tableName)
      .where('penerimaanemklheader_id', id)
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
      .where('penerimaanemklheader_id', id)
      .modify((qb: any) => {
        if (incomingIds.length) qb.whereNotIn('id', incomingIds);
      })
      .del();

    let insertedData: any = null;
    if (newRows.length > 0) {
      // Setiap kolom ditulis EKSPLISIT (termasuk yang bernilai null). Kalau ada
      // yang dibiarkan undefined, knex menulis `DEFAULT` dan Postgres mengisi
      // dengan default kolomnya — '' untuk kolom *_nobukti — yang lalu ditolak
      // foreign key-nya.
      const toInsert = newRows.map((r: any) => ({
        penerimaanemklheader_id: r.penerimaanemklheader_id ?? id,
        nobukti: r.nobukti ?? '',
        keterangan: r.keterangan ?? null,
        nominal: r.nominal,
        pengeluaranemkl_nobukti: this.toNullableRef(r.pengeluaranemkl_nobukti),
        penerimaanemkl_nobukti: this.toNullableRef(r.penerimaanemkl_nobukti),
        karyawan_id: r.karyawan_id ?? null,
        info: r.info ?? null,
        modifiedby: r.modifiedby ?? '',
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
        postingdari: 'PENERIMAAN EMKL DETAIL',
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

  async findAll({ search, filters, sort }: FindAllParams, trx: any) {
    if (!filters?.nobukti) {
      return {
        data: [],
      };
    }
    try {
      const query = trx
        .from(trx.raw(`${this.tableName} as p`))
        .select(
          'p.id',
          'p.penerimaanemklheader_id',
          'p.nobukti',
          'p.nominal',
          'p.keterangan',
          'p.pengeluaranemkl_nobukti',
          'p.penerimaanemkl_nobukti',
          'p.karyawan_id',
          'p.info',
          'p.modifiedby',
          trx.raw(
            "TO_CHAR(p.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
          ),
          trx.raw(
            "TO_CHAR(p.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
          ),
        )
        .where('p.nobukti', filters.nobukti);

      const excludeSearchKeys = ['tglDari', 'tglSampai', 'nobukti'];
      const searchFields = Object.keys(filters || {}).filter(
        (k) => !excludeSearchKeys.includes(k),
      );

      if (search && searchFields.length > 0) {
        const sanitized = String(search).trim();
        query.where((qb: any) => {
          searchFields.forEach((field) => {
            if (field === 'created_at' || field === 'updated_at') {
              qb.orWhereRaw(
                `TO_CHAR(p.${field}, 'DD-MM-YYYY HH24:MI:SS') ilike ?`,
                [`%${escapeLike(sanitized)}%`],
              );
            } else {
              qb.orWhere(`p.${field}`, 'ilike', `%${escapeLike(sanitized)}%`);
            }
          });
        });
      }

      Object.entries(filters || {}).forEach(([key, rawValue]) => {
        if (excludeSearchKeys.includes(key)) return;
        if (rawValue === null || rawValue === undefined || rawValue === '')
          return;
        const value = String(rawValue);
        if (key === 'created_at' || key === 'updated_at') {
          query.andWhereRaw(
            `TO_CHAR(p.${key}, 'DD-MM-YYYY HH24:MI:SS') ilike ?`,
            [`%${escapeLike(value)}%`],
          );
        } else {
          query.andWhere(`p.${key}`, 'ilike', `%${escapeLike(value)}%`);
        }
      });

      if (sort?.sortBy && sort?.sortDirection) {
        query.orderBy(`p.${sort.sortBy}`, sort.sortDirection);
      } else {
        query.orderBy('p.created_at', 'asc');
      }

      const result = await query;
      return {
        data: result,
      };
    } catch (error) {
      // HttpException (400 validasi, 404 tidak ditemukan) WAJIB diteruskan
      // apa adanya; dibungkus ulang jadi 500 dan pesannya hilang.
      if (error instanceof HttpException) throw error;
      console.error('Error in findAll Penerimaan Emkl Detail', error);
      throw new Error(error);
    }
  }

  findOne(id: string) {
    return `This action returns a #${id} penerimaanemkldetail`;
  }

  update(
    id: number,
    updatePenerimaanemkldetailDto: UpdatePenerimaanemkldetailDto,
  ) {
    return `This action updates a #${id} penerimaanemkldetail`;
  }

  remove(id: string) {
    return `This action removes a #${id} penerimaanemkldetail`;
  }
}
