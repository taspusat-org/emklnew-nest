import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  HttpException,
} from '@nestjs/common';
import { CreateDivisiDto } from './dto/create-divisi.dto';
import { UpdateDivisiDto } from './dto/update-divisi.dto';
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
export class DivisiService {
  private readonly logger = new Logger(DivisiService.name);
  constructor(
    @Inject('REDIS_CLIENT') private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
  ) {}
  private readonly tableName = 'divisi';
  private readonly viewName = 'vdivisi';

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
      statusaktif: dto.statusaktif,
      info: dto.info ?? null,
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
        // Yang tampil di grid teksnya, bukan id parameter-nya.
        return { col: 'text', dir };
      default:
        return { col: sortBy || 'nama', dir };
    }
  }

  /**
   * Posisi baris `id` pada urutan & filter grid, lalu jendela 5 halaman di
   * sekitarnya — pola yang sama dengan DaftarBankService.buildGridWindow.
   * row_number() memakai ORDER BY yang persis sama dengan findAll (termasuk
   * tiebreaker `jo.id asc`), jadi nilai kembar dan NULL diperlakukan identik;
   * COUNT(*) <= nilai tanpa tiebreaker memberi posisi yang sama untuk semua
   * baris berisi nilai kembar sehingga sorotan mendarat di baris lain.
   */
  private async buildGridWindow(
    id: string,
    ctx: {
      search?: string;
      filters?: Record<string, any>;
      sortBy?: string;
      sortDirection?: string;
      limit?: number | string;
    },
    db: any,
  ): Promise<{
    itemIndex: number;
    pageNumber: number;
    fetchedPages: number[];
    pagedData: Record<number, any[]>;
    rows: any[];
  }> {
    // limit bisa datang sebagai string dari query/body; tanpa Number() seluruh
    // aritmetika halaman jadi perangkaian string ("0" + "10" = "010").
    const limit = Number(ctx.limit) > 0 ? Number(ctx.limit) : 50;
    const filters = ctx.filters ?? {};
    const search = ctx.search ?? '';
    const { col, dir } = this.resolvePositionOrder(
      ctx.sortBy ?? 'nama',
      ctx.sortDirection ?? 'asc',
    );

    const totalRow = await db(`${this.viewName} as jo`)
      .count('jo.id as total')
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .first();
    const totalItems = Number(totalRow?.total ?? 0);

    // `dir` berasal dari whitelist ('asc' | 'desc'), aman diinterpolasi.
    const ranked = db(`${this.viewName} as jo`)
      .select(
        'jo.id',
        db.raw(
          `row_number() over (order by jo.?? ${dir}, jo.id asc) as posisi`,
          [col],
        ),
      )
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .as('x');
    const rankRow = await db
      .from(ranked)
      .select('x.posisi')
      .where('x.id', id)
      .first();
    // Baris tidak lolos filter yang sedang aktif -> arahkan ke halaman 1.
    const posisi = Number(rankRow?.posisi ?? 1);

    const pageNumber = Math.max(1, Math.ceil(posisi / limit));
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const fetchedPages = getFetchedPages(pageNumber, totalPages);
    const startPage = fetchedPages[0];
    const endPage = fetchedPages[fetchedPages.length - 1];

    const result = await this.findAll(
      {
        search,
        filters,
        pagination: {
          page: startPage,
          limit: (endPage - startPage + 1) * limit,
          customOffset: (startPage - 1) * limit,
        },
        sort: { sortBy: ctx.sortBy ?? 'nama', sortDirection: dir },
        isLookUp: false,
        useCustomOffset: true,
      },
      db,
    );

    const rows = result?.data ?? [];
    const pagedData: Record<number, any[]> = {};
    fetchedPages.forEach((p, i) => {
      pagedData[p] = rows.slice(i * limit, (i + 1) * limit);
    });
    const { zeroBasedIndex } = calculateItemIndex(posisi, fetchedPages, limit);

    return {
      itemIndex: Math.max(0, zeroBasedIndex),
      pageNumber,
      fetchedPages,
      pagedData,
      rows,
    };
  }

  /**
   * 23503 saat ADD/EDIT = id lookup (statusaktif) tidak ada di tabel parameter,
   * jadi ini salah input client (400), bukan kegagalan sistem (500). Pada
   * DELETE arti 23503 kebalikannya (masih dipakai data lain) dan ditangani
   * lockAndDestroy.
   */
  private isForeignKeyError(error: unknown): boolean {
    return (error as { code?: string })?.code === '23503';
  }

  async create(CreateDivisiDto: any, trx: any) {
    try {
      const uuid = await uuidV7(trx);
      const insertData = this.buildInsertData(CreateDivisiDto, uuid);
      await trx(this.tableName).insert(insertData);
      const newItem = await trx(this.viewName).where('id', uuid).first();

      const { itemIndex, pageNumber, fetchedPages, pagedData, rows } =
        await this.buildGridWindow(uuid, CreateDivisiDto, trx);

      // 6. Side-effects
      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD DIVISI',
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
      // yang menelan error — jadi tanpa try/catch, Redis yang mati atau menolak
      // tulis menggagalkan SIMPAN yang sudah berhasil dan me-rollback transaksinya.
      try {
        await this.redisService.set(
          `${this.tableName}-page-${pageNumber}`,
          JSON.stringify(rows),
        );
      } catch (error) {
        this.logger.warn(
          `Gagal menulis cache halaman grid (diabaikan): ${error?.message}`,
        );
      }

      return {
        newItem,
        itemIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (this.isForeignKeyError(error)) {
        throw new BadRequestException([
          { path: ['statusaktif'], message: 'Status Aktif tidak valid' },
        ]);
      }
      this.logger.error('Error creating divisi', error?.stack);
      throw new InternalServerErrorException('Failed to create divisi');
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
      // Default WAJIB 'asc': ternary terbalik ('asc' ? asc : desc) membuat
      // request tanpa sortDirection diam-diam turun, sehingga urutan grid dan
      // urutan hitungan posisi tidak sama.
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
      const safeFilters = filters || {};
      // Count dari tabel BASE (divisi), bukan view vdivisi. View hanya
      // menambah kolom _text/_memo lewat LEFT JOIN ke parameter — LEFT JOIN tidak
      // pernah mengubah jumlah baris, jadi count base == count view tapi tanpa
      // overhead 4 JOIN (pada ~1jt baris: ~297ms -> ~119ms). applyFilters hanya
      // mereferensikan kolom yang ada di tabel base (nama, keterangan, status*,
      // created_at, updated_at, modifiedby) sehingga hasilnya identik.
      const countResult = await trx(`${this.tableName} as jo`)
        .count('jo.id as total')
        .modify((qb) => this.applyFilters(qb, safeFilters, search))
        .first();
      const total = Number(countResult?.total ?? 0);

      // Lookup dengan hasil > 500 baris: JANGAN tarik semua baris. Path lookup
      // tidak mengirim limit (limit=0) sehingga query mengambil SELURUH tabel —
      // divisi ~1jt baris → serialisasi JSON melempar "RangeError: Invalid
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
        'jo.statusaktif',
        'jo.statusaktif_uuid',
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
      this.logger.error('Error fetching divisi data', error?.stack);
      throw new InternalServerErrorException('Failed to fetch divisi data');
    }
  }

  async update(id: string, data: any, trx: any) {
    try {
      const existedData = await trx(this.tableName).where('id', id).first();

      if (!existedData) {
        throw new NotFoundException('DATA DIVISI TIDAK DITEMUKAN.');
      }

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

      const { itemIndex, pageNumber, fetchedPages, pagedData, rows } =
        await this.buildGridWindow(id, data, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT DIVISI',
          idtrans: updatedItem.id,
          nobuktitrans: updatedItem.id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: updatedItem.modifiedby,
        },
        trx,
      );

      // Lihat catatan di create(): tulis cache best-effort, Redis mati tidak
      // boleh menggagalkan SIMPAN yang transaksinya sudah berhasil.
      try {
        await this.redisService.set(
          `${this.tableName}-page-${pageNumber}`,
          JSON.stringify(rows),
        );
      } catch (error) {
        this.logger.warn(
          `Gagal menulis cache halaman grid (diabaikan): ${error?.message}`,
        );
      }
      return {
        updatedItem,
        itemIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (this.isForeignKeyError(error)) {
        throw new BadRequestException([
          { path: ['statusaktif'], message: 'Status Aktif tidak valid' },
        ]);
      }
      this.logger.error('Error updating divisi', error?.stack);
      throw new InternalServerErrorException('Failed to update divisi');
    }
  }

  async delete(id: string, trx: any, modifiedby: string) {
    try {
      // lockAndDestroy memulangkan `true` (bukan error) saat baris tidak ada,
      // sehingga tanpa cek ini DELETE id ngawur balas 200 "deleted".
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException('DATA DIVISI TIDAK DITEMUKAN.');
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
          postingdari: 'DELETE DIVISI',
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
      throw new InternalServerErrorException('Failed to delete data');
    }
  }

  private readonly EXPORT_COLUMNS = ['jo.nama', 'jo.keterangan', 'jo.text'];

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
      judullaporan: judullaporan ?? 'Laporan Divisi',
      usercetak: username,
      tglcetak,
      judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: any,
  ): Promise<number> {
    const result = await db(`${this.tableName} as jo`)
      .count('jo.id as total')
      .modify((qb: any) => this.applyFilters(qb, filters || {}, search))
      .first();

    return Number(result?.total ?? 0);
  }

  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN DIVISI',
      'Data Export',
    ],
    headers: ['NO.', 'NAMA', 'KETERANGAN', 'STATUS AKTIF'],
    columnWidths: [5, 30, 25, 20],

    // Mode streaming tidak bisa auto-fit, jadi lebarnya ditetapkan di sini.
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nama,
      row.keterangan,
      row.text,
    ],
  };

  async buildExcelBuffer(data: any[]): Promise<Buffer> {
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet('Data Export');

    worksheet.mergeCells('A1:D1');
    worksheet.mergeCells('A2:D2');
    worksheet.mergeCells('A3:D3');
    worksheet.getCell('A1').value = 'PT. TRANSPORINDO AGUNG SEJAHTERA';
    worksheet.getCell('A2').value = 'LAPORAN DIVISI';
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
      `laporan_divisi_${Date.now()}.xlsx`,
    );
    await fs.promises.writeFile(tempFilePath, buffer);

    return tempFilePath;
  }
}
