import {
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  HttpException,
} from '@nestjs/common';
import { CreateJenisOrderanDto } from './dto/create-jenisorderan.dto';
import { UpdateJenisOrderanDto } from './dto/update-jenisorderan.dto';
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
import { RunningNumberService } from '../running-number/running-number.service';
import * as fs from 'fs';
import * as path from 'path';
import { Workbook, Column } from 'exceljs';
import { Knex } from 'knex';
import { EXCEL_FORMAT } from 'src/common/report/export-job.service';

@Injectable()
export class JenisOrderanService {
  private readonly logger = new Logger(JenisOrderanService.name);
  constructor(
    @Inject('REDIS_CLIENT') private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
  ) {}
  private readonly tableName = 'jenisorder';
  private readonly viewName = 'vjenisorder';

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
            // WAJIB `query`, bukan `qb`: `qb` adalah builder LUAR, dan syarat
            // yang ditempelkan ke sana dari dalam callback grup tidak pernah
            // ikut ter-render — pencarian global ke CREATED AT / UPDATED AT
            // jadi diam-diam tidak punya syarat apa pun lalu balas 0 baris.
            query.orWhereRaw(
              "to_char(jo.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?",
              [field, `%${escapeLike(sanitizedValue)}%`],
            );
          } else {
            query.orWhere(
              `jo.${field}`,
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

      const sanitizedValue = escapeLike(String(rawValue));
      if (dateFields.includes(key)) {
        qb.andWhereRaw("to_char(jo.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
          key,
          `%${escapeLike(sanitizedValue)}%`,
        ]);
      } else {
        // ✅ prefix jo. agar konsisten dengan alias view
        qb.andWhere(`jo.${key}`, 'ilike', `%${escapeLike(sanitizedValue)}%`);
      }
    });
  }

  private buildInsertData(dto: any, uuid?: string): Record<string, any> {
    return {
      id: uuid ? uuid : dto.uuid, // id (uuidV7)
      nama: dto.nama ? dto.nama.toUpperCase() : null,
      keterangan: dto.keterangan ? dto.keterangan.toUpperCase() : null,
      statusformat: dto.statusformat,
      statusaktif: dto.statusaktif,
      info: dto.info ?? null,
      modifiedby: dto.modifiedby,
      created_at: dto.created_at || this.utilsService.getTime(),
      updated_at: dto.updated_at || this.utilsService.getTime(),
    };
  }

  /**
   * Predikat "baris ini dan semua yang ada DI ATASNYA" untuk menghitung posisi.
   *
   * Harus mencerminkan urutan findAll PERSIS, termasuk tiebreaker `id`:
   * membandingkan kolom urut saja menaruh baris di UJUNG blok kembarnya —
   * sorotan setelah simpan lalu meleset sejauh jumlah kembarannya.
   *
   * NULL ikut aturan PostgreSQL: ASC menaruhnya paling bawah, DESC paling atas.
   * Disalin dari jenisprosesfee, aliasnya saja yang beda (jo).
   */
  private posisiPredikat(
    qb: any,
    col: string,
    dir: 'asc' | 'desc',
    baris: Record<string, any>,
  ): void {
    const nilai = baris[col];
    const sebelum = dir === 'desc' ? '>' : '<';

    if (nilai === null || nilai === undefined) {
      if (dir === 'asc') qb.whereNotNull(col);
      qb.orWhere((q: any) =>
        q.whereNull(col).andWhere('jo.id', '<=', baris.id),
      );
      return;
    }

    qb.where(col, sebelum, nilai).orWhere((q: any) =>
      q.where(col, '=', nilai).andWhere('jo.id', '<=', baris.id),
    );
    if (dir === 'desc') qb.orWhereNull(col);
  }

  private resolvePositionOrder(
    sortBy: string,
    sortDirection: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
    switch (sortBy) {
      case 'statusformat':
        return { col: 'statusformat_text', dir };
      case 'statusaktif':
        // Yang tampil di grid teksnya, bukan id parameter-nya.
        return { col: 'text', dir };
      default:
        // Fallback WAJIB: create/update dipanggil dengan payload yang kadang
        // tidak membawa sortBy, dan `where(undefined, ...)` bikin query gagal.
        return { col: sortBy || 'nama', dir };
    }
  }

  async create(CreateJenisOrderanDto: any, trx: any) {
    try {
      const {
        sortBy,
        sortDirection,
        filters,
        search,
        page,
        limit: limitMentah,
        info,
      } = CreateJenisOrderanDto;
      // limit WAJIB angka: dari query string isinya string ('50') sehingga
      // `dataIndex += limit` menyambung teks ('0'+'50'='050') dan itemIndex
      // ngaco. Tanpa limit sama sekali, pageNumber jadi NaN.
      const limit = Number(limitMentah) > 0 ? Number(limitMentah) : 50;

      const uuid = await uuidV7(trx);
      const insertData = this.buildInsertData(CreateJenisOrderanDto, uuid);
      await trx(this.tableName).insert(insertData);
      const newItem = await trx(this.viewName).where('id', uuid).first();

      const existingData = await trx(`${this.viewName} as jo`)
        .where('id', newItem.id)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();

      // 3. Hitung posisi & total dengan filter yang sama
      let posisi: number;
      let totalItems: number;

      // totalItems selalu dihitung dengan filter — fix bug utama
      const totalRecords = await trx(`${this.viewName} as jo`)
        .count('id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      totalItems = Number(totalRecords?.total ?? 0);

      if (existingData) {
        const { col: posCol, dir: posDir } = this.resolvePositionOrder(
          sortBy,
          sortDirection,
        );
        const resultposition = await trx(`${this.viewName} as jo`)
          .count('* as posisi')
          .where((qb) => this.posisiPredikat(qb, posCol, posDir, existingData))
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
          sort: { sortBy, sortDirection: sortDirection?.toLowerCase() },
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
          postingdari: 'ADD JENIS ORDERAN',
          idtrans: newItem.id,
          nobuktitrans: newItem.id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: newItem.modifiedby,
        },
        trx,
      );

      // Cache halaman ini cuma titipan: `REDIS_CLIENT` adalah instance ioredis
      // mentah (lihat redis.module.ts) — BUKAN RedisService yang menelan error
      // — jadi tanpa try/catch, Redis yang mati ("Stream isn't writeable")
      // menggagalkan SIMPAN yang sudah berhasil dan me-rollback transaksinya.
      // Grid tetap jalan karena `pagedData` ikut di respons ini.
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
      throw new Error(`Error creating jenis orderan: ${error.message}`);
    }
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

      const sortBy = sort?.sortBy || 'nama'; // fix: was 'creditlimit'
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'asc' ? 'asc' : 'desc';
      const safeFilters = filters || {};
      // Count dari VIEW, bukan tabel base. Beda dengan alatbayar: grid jenis
      // orderan memfilter format_nama, kolom turunan yang hanya ada di view —
      // count ke tabel base langsung error "column jo.format_nama does not
      // exist". LEFT JOIN tidak mengubah jumlah baris, jadi hasilnya tetap sama.
      const countResult = await trx(`${this.viewName} as jo`)
        .count('jo.id as total')
        .modify((qb) => this.applyFilters(qb, safeFilters, search))
        .first();
      const total = Number(countResult?.total ?? 0);

      // Lookup dengan hasil > 500 baris: JANGAN tarik semua baris. Path lookup
      // tidak mengirim limit (limit=0) sehingga query mengambil SELURUH tabel —
      // jenisorderan ~1jt baris → serialisasi JSON melempar "RangeError: Invalid
      // string length" (melebihi batas panjang string V8) → 500. Balas
      // type:'json' tanpa data agar komponen LookUp beralih ke server-side
      // search, konsisten dgn responseType path normal (>500 → 'json') dan guard
      // di PengeluaranheaderService.findAll.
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

      // Data dari view (mengandung _text, _memo, dll)
      const query = trx(`${this.viewName} as jo`).select([
        'jo.id',
        'jo.uuid',
        'jo.nama',
        'jo.keterangan',
        'jo.statusformat',
        'jo.statusaktif',
        'jo.statusaktif_uuid',
        'jo.statusformat_text',
        'jo.statusformat_uuid',
        'jo.statusformat_memo',
        'jo.format_nama',
        'jo.text',
        'jo.memo',
        'jo.info',
        'jo.modifiedby',
        trx.raw(
          "to_char(jo.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
        ),
        trx.raw(
          "to_char(jo.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
        ),
      ]);

      query.modify((qb) => this.applyFilters(qb, safeFilters, search));

      if (sortBy === 'statusaktif') {
        query.orderBy('jo.text', sortDirection);
      } else if (sortBy === 'statusformat' || sortBy === 'format_nama') {
        query.orderBy('jo.statusformat_text', sortDirection);
      } else {
        query.orderBy(`jo.${sortBy}`, sortDirection);
      }
      // Tiebreaker WAJIB: tiap halaman diambil lewat query LIMIT/OFFSET
      // terpisah, dan ORDER BY yang nilainya seri (mis. sort STATUS AKTIF yang
      // cuma punya 2 nilai) tak dijamin stabil antar query → satu baris bisa
      // muncul di dua halaman ("two children with the same key" di grid).
      query.orderBy('jo.id', 'asc');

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
      // HttpException (400 validasi, 404 tidak ditemukan) WAJIB diteruskan
      // apa adanya; dibungkus ulang jadi 500 dan pesannya hilang.
      if (error instanceof HttpException) throw error;
      this.logger.error('Error fetching jenisorderan data', error?.stack);
      throw new InternalServerErrorException(
        'Failed to fetch jenisorderan data',
      );
    }
  }

  async update(id: string, data: any, trx: any) {
    try {
      const existedData = await trx(this.tableName).where('id', id).first();

      if (!existedData) {
        throw new Error('Jenis Orderan not found');
      }

      const {
        sortBy,
        sortDirection,
        filters,
        search,
        limit: limitMentah,
      } = data;
      // limit WAJIB angka: dari query string isinya string ('50') sehingga
      // `dataIndex += limit` menyambung teks ('0'+'50'='050') dan itemIndex
      // ngaco. Tanpa limit sama sekali, pageNumber jadi NaN.
      const limit = Number(limitMentah) > 0 ? Number(limitMentah) : 50;
      const insertData = this.buildInsertData(data);
      delete insertData.id;
      delete insertData.created_at;

      const hasChanges = this.utilsService.hasChanges(insertData, existedData);

      if (hasChanges) {
        insertData.updated_at = this.utilsService.getTime();
        await trx(this.tableName).where('id', id).update(insertData);
      }

      // Ambil baris yang SUDAH diperbarui dari view — sama persis seperti create
      // mengambil `newItem` by uuid. View memuat kolom turunan (_text/_uuid/
      // _memo) yang tidak ada di tabel base; dipakai untuk acuan posisi dan
      // sebagai data balikan agar polanya konsisten dengan ADD. Query tanpa
      // filter supaya baris selalu ketemu walau hasil edit tak lagi cocok
      // dengan filter aktif.
      const updatedItem = await trx(this.viewName).where('id', id).first();

      const existingData = await trx(`${this.viewName} as jo`)
        .where('id', updatedItem.id)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();

      // 3. Hitung posisi & total dengan filter yang sama
      let posisi: number;
      let totalItems: number;

      // totalItems selalu dihitung dengan filter — fix bug utama
      const totalRecords = await trx(`${this.viewName} as jo`)
        .count('id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      totalItems = Number(totalRecords?.total ?? 0);
      if (existingData) {
        // Sama seperti create: hitung posisi memakai kolom & arah yang sama
        // dengan urutan tampil grid (kolom teks untuk status), bukan id UUID.
        const { col: posCol, dir: posDir } = this.resolvePositionOrder(
          sortBy,
          sortDirection,
        );
        const resultposition = await trx(`${this.viewName} as jo`)
          .count('* as posisi')
          .where((qb) => this.posisiPredikat(qb, posCol, posDir, existingData))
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
          sort: { sortBy, sortDirection: sortDirection?.toLowerCase() },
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
          postingdari: 'EDIT JENIS ORDERAN',
          idtrans: updatedItem.id,
          nobuktitrans: updatedItem.id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: updatedItem.modifiedby,
        },
        trx,
      );

      // Cache halaman ini cuma titipan: `REDIS_CLIENT` adalah instance ioredis
      // mentah (lihat redis.module.ts) — BUKAN RedisService yang menelan error
      // — jadi tanpa try/catch, Redis yang mati ("Stream isn't writeable")
      // menggagalkan SIMPAN yang sudah berhasil dan me-rollback transaksinya.
      // Grid tetap jalan karena `pagedData` ikut di respons ini.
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
      console.error('Error updating Jenis Orderan:', error);
      throw new Error('Failed to update Jenis Orderan');
    }
  }

  async delete(id: string, trx: any, modifiedby: string) {
    try {
      // `lockAndDestroy` memulangkan `true` kalau barisnya tidak ada, bukan
      // error — tanpa cek ini DELETE id asing dijawab 200 "berhasil".
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException('DATA JENIS ORDERAN TIDAK DITEMUKAN.');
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
          postingdari: 'DELETE JENIS ORDERAN',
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
      // HttpException (400 validasi, 404 tidak ditemukan) WAJIB diteruskan
      // apa adanya; dibungkus ulang jadi 500 dan pesannya hilang.
      if (error instanceof HttpException) throw error;
      console.error('Error deleting data:', error);
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException('Failed to delete data');
    }
  }

  private readonly EXPORT_COLUMNS = [
    'jo.nama',
    'jo.keterangan',
    'jo.statusformat_text',
    'jo.text',
  ];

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
      sort?.sortDirection?.toLowerCase() === 'asc' ? 'asc' : 'desc';

    const query = db(`${this.viewName} as jo`)
      .select(this.EXPORT_COLUMNS)
      .modify((qb: any) => this.applyFilters(qb, safeFilters, search));

    if (sortBy === 'statusaktif') {
      query.orderBy('jo.text', sortDirection);
    } else if (sortBy === 'statusformat' || sortBy === 'format_nama') {
      query.orderBy('jo.statusformat_text', sortDirection);
    } else {
      query.orderBy(`jo.${sortBy}`, sortDirection);
    }

    return query;
  }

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
      judullaporan: judullaporan ?? 'Laporan Jenis Orderan',
      usercetak: username,
      tglcetak,
      judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: any,
  ): Promise<number> {
    const result = await db(`${this.viewName} as jo`)
      .count('jo.id as total')
      .modify((qb: any) => this.applyFilters(qb, filters || {}, search))
      .first();

    return Number(result?.total ?? 0);
  }

  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN JENIS ORDERAN',
      'Data Export',
    ],
    headers: ['NO.', 'NAMA', 'KETERANGAN', 'FORMAT', 'STATUS AKTIF'],
    columnWidths: [5, 30, 25, 25, 20],

    // Mode streaming tidak bisa auto-fit, jadi lebarnya ditetapkan di sini.
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nama,
      row.keterangan,
      row.statusformat_text,
      row.text,
    ],
  };

  async buildExcelBuffer(data: any[]): Promise<Buffer> {
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet('Data Export');

    worksheet.mergeCells('A1:E1');
    worksheet.mergeCells('A2:E2');
    worksheet.mergeCells('A3:E3');
    worksheet.getCell('A1').value = 'PT. TRANSPORINDO AGUNG SEJAHTERA';
    worksheet.getCell('A2').value = 'LAPORAN JENIS ORDERAN';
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

    const headers = ['NO.', 'NAMA', 'KETERANGAN', 'FORMAT', 'STATUS AKTIF'];

    headers.forEach((header, index) => {
      const cell = worksheet.getCell(5, index + 1);
      cell.value = header;
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFF00' },
      };
      cell.font = { bold: true, name: 'Tahoma', size: 10 };
      cell.alignment = {
        horizontal: index === 0 ? 'right' : 'center',
        vertical: 'middle',
      };
      cell.border = {
        top: { style: 'thin' },
        left: { style: 'thin' },
        bottom: { style: 'thin' },
        right: { style: 'thin' },
      };
    });

    data.forEach((row, rowIndex) => {
      const currentRow = rowIndex + 6;
      const rowValues = [
        rowIndex + 1,
        row.nama,
        row.keterangan,
        row.statusformat_text,
        row.text,
      ];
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

    const adjustCols = [5, 6, 7];
    adjustCols.forEach((colIndex) => {
      const col = worksheet.getColumn(colIndex);
      const currentWidth = col.width ?? 20;
      col.width = Math.max(10, currentWidth / 2);
    });

    worksheet.getColumn(1).width = 6;

    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  async exportToExcel(data: any[]) {
    const buffer = await this.buildExcelBuffer(data);

    const tempDir = path.resolve(process.cwd(), 'tmp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const tempFilePath = path.resolve(
      tempDir,
      `laporan_jenisorderan_${Date.now()}.xlsx`,
    );
    await fs.promises.writeFile(tempFilePath, buffer);

    return tempFilePath;
  }
}
