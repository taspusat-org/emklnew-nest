import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import { withReportMeta } from 'src/common/report/report-meta';
import { Workbook } from 'exceljs';
import * as fs from 'fs';
import * as path from 'path';
import { dbMssql } from 'src/common/utils/db';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { RedisService } from 'src/common/redis/redis.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import {
  EXCEL_FORMAT,
  ExportSheetDefinition,
} from 'src/common/report/export-job.service';
import {
  calculateItemIndex,
  getFetchedPages,
  toNumeric,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';

type SortDirection = 'asc' | 'desc';
type GridFilters = Record<string, string | number | null | undefined>;

/** State grid yang ikut dikirim frontend bersama payload create/update. */
export interface AsalKapalGridState {
  search?: string;
  filters?: GridFilters;
  sortBy?: string;
  sortDirection?: string;
  limit?: number | string;
}

export interface AsalKapalExportRow {
  cabang: string | null;
  keterangan: string | null;
  nominal: string | number | null;
  container: string | null;
  text: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface AsalKapalGridPosition {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, unknown[]>;
  totalPages: number;
  totalItems: number;
}

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

@Injectable()
export class AsalkapalService {
  private readonly logger = new Logger(AsalkapalService.name);
  // Dipakai juga untuk redis key `asalkapal-page-<n>` yang dibaca frontend.
  private readonly tableName = 'asalkapal';
  // View: asalkapal + nama cabang, nama container & teks/memo status aktif.
  private readonly viewName = 'vasalkapal';

  // Kolom teks yang boleh difilter/dicari. Kunci query lain (mis. param milik
  // LookUp) diabaikan supaya tidak pernah menjadi nama kolom SQL.
  private static readonly TEXT_COLUMNS = [
    'cabang',
    'keterangan',
    'container',
    'modifiedby',
  ];
  private static readonly DATE_COLUMNS = ['created_at', 'updated_at'];

  // Kunci sort grid -> kolom view. Status aktif diurutkan menurut teksnya.
  private static readonly SORT_COLUMNS: Readonly<Record<string, string>> = {
    cabang: 'cabang',
    keterangan: 'keterangan',
    nominal: 'nominal',
    container: 'container',
    statusaktif: 'text',
    modifiedby: 'modifiedby',
    created_at: 'created_at',
    updated_at: 'updated_at',
  };
  private static readonly DEFAULT_SORT = 'cabang';
  private static readonly DEFAULT_LIMIT = 50;
  private static readonly LOOKUP_LOCAL_MAX = 500;

  constructor(
    // Wrapper RedisService: cache best-effort, tidak menggagalkan simpan saat
    // Redis mati.
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}

  private orWhereNominalLike(qb: Knex.QueryBuilder, like: string): void {
    // Cocokkan format tampilan grid (10,000.00) maupun angka polos (10000).
    qb.orWhereRaw("TO_CHAR(ak.nominal, 'FM999,999,999,999,990.00') ILIKE ?", [
      like,
    ]).orWhereRaw('CAST(ak.nominal AS TEXT) ILIKE ?', [like]);
  }

  private applyFilters(
    qb: Knex.QueryBuilder,
    filters: GridFilters = {},
    search?: string,
  ): void {
    const keyword = String(search ?? '').trim();
    if (keyword) {
      const like = `%${escapeLike(keyword)}%`;
      qb.where((query) => {
        AsalkapalService.TEXT_COLUMNS.forEach((col) => {
          query.orWhere(`ak.${col}`, 'ilike', like);
        });
        AsalkapalService.DATE_COLUMNS.forEach((col) => {
          query.orWhereRaw("TO_CHAR(ak.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
            col,
            like,
          ]);
        });
        query.orWhere('ak.text', 'ilike', like);
        this.orWhereNominalLike(query, like);
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      if (rawValue === null || rawValue === undefined || rawValue === '') {
        return;
      }
      const value = String(rawValue);
      const like = `%${escapeLike(value)}%`;

      if (AsalkapalService.TEXT_COLUMNS.includes(key)) {
        qb.andWhere(`ak.${key}`, 'ilike', like);
      } else if (AsalkapalService.DATE_COLUMNS.includes(key)) {
        qb.andWhereRaw("TO_CHAR(ak.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
          key,
          like,
        ]);
      } else if (key === 'nominal') {
        qb.andWhere((query) => this.orWhereNominalLike(query, like));
      } else if (key === 'statusaktif') {
        // FilterOptions mengirim id parameter, bukan teks.
        qb.andWhere('ak.statusaktif', value);
      }
    });
  }

  private resolveSort(
    sortBy?: string,
    sortDirection?: string,
  ): { sortKey: string; col: string; dir: SortDirection } {
    const sortKey =
      sortBy && hasOwn(AsalkapalService.SORT_COLUMNS, sortBy)
        ? sortBy
        : AsalkapalService.DEFAULT_SORT;
    const dir: SortDirection =
      String(sortDirection ?? '').toLowerCase() === 'desc' ? 'desc' : 'asc';
    return {
      sortKey,
      col: `ak.${AsalkapalService.SORT_COLUMNS[sortKey]}`,
      dir,
    };
  }

  private applySort(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const { col, dir } = this.resolveSort(sortBy, sortDirection);
    // id sebagai tie-breaker: urutan stabil antar halaman (banyak baris
    // bercabang sama) dan identik dengan urutan di findPosition.
    qb.orderBy(col, dir).orderBy('ak.id', 'asc');
  }

  private viewColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'ak.id',
      'ak.cabang_id',
      'ak.cabang',
      'ak.keterangan',
      'ak.nominal',
      'ak.container_id',
      'ak.container',
      'ak.statusaktif',
      'ak.text',
      'ak.memo',
      'ak.modifiedby',
      db.raw("TO_CHAR(ak.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("TO_CHAR(ak.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
    ];
  }

  private buildWriteData(dto: any): Record<string, any> {
    // Uppercase hanya kolom teks. *_id & statusaktif adalah id yang
    // case-sensitive; diubah hurufnya berarti menunjuk id yang tidak ada.
    const data: Record<string, any> = {
      cabang_id: dto.cabang_id,
      keterangan: dto.keterangan
        ? String(dto.keterangan).trim().toUpperCase()
        : null,
      nominal: toNumeric(dto.nominal),
      container_id: dto.container_id,
      statusaktif: dto.statusaktif,
      modifiedby: dto.modifiedby,
    };
    // info tidak dikirim form grid; jangan timpa nilai lama dengan null.
    if (dto.info !== undefined) {
      data.info = dto.info;
    }
    return data;
  }

  private async findViewRow(id: string, db: Knex) {
    return db(`${this.viewName} as ak`)
      .select(this.viewColumns(db))
      .where('ak.id', id)
      .first();
  }

  private async countRows(
    filters: GridFilters,
    search: string | undefined,
    db: Knex,
  ): Promise<number> {
    const result = await db(`${this.viewName} as ak`)
      .count('ak.id as total')
      .modify((qb) => this.applyFilters(qb, filters, search))
      .first();
    return Number(result?.total ?? 0);
  }

  /** Query posisi (ROW_NUMBER) — dipisah agar SQL-nya bisa diuji. */
  buildPositionQuery(
    id: string,
    state: AsalKapalGridState,
    db: Knex,
  ): Knex.QueryBuilder {
    const { col, dir } = this.resolveSort(state.sortBy, state.sortDirection);
    // ORDER BY identik dengan applySort, jadi nilai kembar (mis. cabang sama)
    // tetap menghasilkan posisi yang sama persis dengan urutan grid.
    const ranked = db(`${this.viewName} as ak`)
      .select(
        'ak.id',
        db.raw(`ROW_NUMBER() OVER (ORDER BY ?? ${dir}, ?? asc) as posisi`, [
          col,
          'ak.id',
        ]),
      )
      .modify((qb) => this.applyFilters(qb, state.filters || {}, state.search));

    return db(ranked.as('r')).select('r.posisi').where('r.id', id).first();
  }

  /** Posisi (1-based) baris pada grid, atau 0 bila tidak lolos filter. */
  async findPosition(
    id: string,
    state: AsalKapalGridState,
    db: Knex,
  ): Promise<number> {
    const row = await this.buildPositionQuery(id, state, db);
    return Number(row?.posisi ?? 0);
  }

  /**
   * Window halaman di sekitar baris yang baru disimpan, supaya grid bisa
   * langsung memfokuskannya tanpa refetch. Window yang sama disimpan di redis
   * `asalkapal-page-<n>`.
   */
  private async buildGridPosition(
    id: string,
    state: AsalKapalGridState,
    db: Knex,
  ): Promise<AsalKapalGridPosition> {
    const filters = state.filters || {};
    const search = state.search || '';
    const limit =
      Number(state.limit) > 0
        ? Number(state.limit)
        : AsalkapalService.DEFAULT_LIMIT;
    const { sortKey, dir } = this.resolveSort(
      state.sortBy,
      state.sortDirection,
    );

    const totalItems = await this.countRows(filters, search, db);
    // Baris yang tidak lolos filter aktif tidak tampil -> arahkan ke halaman 1.
    const posisi =
      (await this.findPosition(
        id,
        { filters, search, sortBy: sortKey, sortDirection: dir },
        db,
      )) || 1;

    const pageNumber = Math.ceil(posisi / limit);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const fetchedPages = getFetchedPages(pageNumber, totalPages);
    const startPage = fetchedPages[0];
    const endPage = fetchedPages[fetchedPages.length - 1];

    const result = await this.findAll(
      {
        search,
        filters: filters as Record<string, string | number>,
        pagination: {
          page: startPage,
          limit: (endPage - startPage + 1) * limit,
          customOffset: (startPage - 1) * limit,
        },
        sort: { sortBy: sortKey, sortDirection: dir },
        isLookUp: false,
        useCustomOffset: true,
      },
      db,
    );

    const allFetchedData = result?.data ?? [];
    const pagedData: Record<number, unknown[]> = {};
    fetchedPages.forEach((pageNum, i) => {
      pagedData[pageNum] = allFetchedData.slice(i * limit, (i + 1) * limit);
    });

    const itemIndex = calculateItemIndex(posisi, fetchedPages, limit);

    await this.redisService.set(
      `${this.tableName}-page-${pageNumber}`,
      JSON.stringify(allFetchedData),
    );

    return {
      itemIndex: Math.max(0, itemIndex.zeroBasedIndex),
      pageNumber,
      fetchedPages,
      pagedData,
      totalPages,
      totalItems,
    };
  }

  async create(dto: any, trx: Knex.Transaction) {
    try {
      const id = await uuidV7(trx);
      const now = this.utilsService.getTime();
      await trx(this.tableName).insert({
        id,
        ...this.buildWriteData(dto),
        created_at: now,
        updated_at: now,
      });

      const newItem = await this.findViewRow(id, trx);
      const position = await this.buildGridPosition(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD ASAL KAPAL',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );

      return { newItem, ...position };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Error creating asalkapal', error?.stack);
      throw new Error(`Error creating asalkapal: ${error?.message}`);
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
    db: Knex,
  ) {
    try {
      const page = Number(pagination?.page) > 0 ? Number(pagination?.page) : 1;
      let limit = Number(pagination?.limit) > 0 ? Number(pagination?.limit) : 0;
      const customOffset = pagination?.customOffset;
      const safeFilters: GridFilters = filters || {};

      const total = await this.countRows(safeFilters, search, db);

      if (isLookUp) {
        if (total > AsalkapalService.LOOKUP_LOCAL_MAX) {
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
        // Lookup lokal di-cache di Redux, jadi kirim semua baris.
        limit = 0;
      }

      const query = db(`${this.viewName} as ak`)
        .select(this.viewColumns(db))
        .modify((qb) => this.applyFilters(qb, safeFilters, search))
        .modify((qb) => this.applySort(qb, sort?.sortBy, sort?.sortDirection));

      if (limit > 0) {
        const offset =
          useCustomOffset === true && customOffset !== undefined
            ? customOffset
            : (page - 1) * limit;
        query.offset(offset).limit(limit);
      }

      const data = await query;

      return {
        data,
        type: total > AsalkapalService.LOOKUP_LOCAL_MAX ? 'json' : 'local',
        total,
        pagination: {
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : 1,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error('Error fetching asalkapal data', error?.stack);
      throw new InternalServerErrorException('Failed to fetch asalkapal data');
    }
  }

  async findAllByIds(ids: { id: string }[]) {
    const idList = (Array.isArray(ids) ? ids : [])
      .map((item) => item?.id)
      .filter((id): id is string => typeof id === 'string' && id !== '');
    if (idList.length === 0) return [];

    try {
      return await dbMssql(`${this.viewName} as ak`)
        .select(this.viewColumns(dbMssql))
        .whereIn('ak.id', idList)
        .modify((qb) => this.applySort(qb));
    } catch (error) {
      this.logger.error('Error fetching asalkapal by ids', error?.stack);
      throw new InternalServerErrorException('Failed to fetch asalkapal data');
    }
  }

  async getById(id: string, db: Knex) {
    const row = await this.findViewRow(id, db);
    if (!row) {
      throw new NotFoundException('Data Asal Kapal tidak ditemukan');
    }
    return row;
  }

  async update(id: string, dto: any, trx: Knex.Transaction) {
    try {
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException('Data Asal Kapal tidak ditemukan');
      }

      const updateData = this.buildWriteData(dto);
      if (this.utilsService.hasChanges(updateData, existing)) {
        await trx(this.tableName)
          .where('id', id)
          .update({ ...updateData, updated_at: this.utilsService.getTime() });
      }

      const updatedItem = await this.findViewRow(id, trx);
      const position = await this.buildGridPosition(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT ASAL KAPAL',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );

      return { updatedItem, ...position };
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.logger.error('Error updating asalkapal', error?.stack);
      }
      throw error;
    }
  }

  async delete(id: string, trx: Knex.Transaction, modifiedby: string) {
    try {
      const deletedData = await this.utilsService.lockAndDestroy(
        id,
        this.tableName,
        'id',
        trx,
      );

      // lockAndDestroy mengembalikan `true` bila baris sudah tidak ada.
      if (deletedData === true) {
        return { status: 404, message: 'Data Asal Kapal tidak ditemukan' };
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE ASAL KAPAL',
          idtrans: deletedData.id,
          nobuktitrans: deletedData.id,
          aksi: 'DELETE',
          datajson: JSON.stringify(deletedData),
          modifiedby,
        },
        trx,
      );

      return { status: 200, message: 'Data deleted successfully', deletedData };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Error deleting asalkapal', error?.stack);
      throw new InternalServerErrorException('Failed to delete data');
    }
  }

  /**
   * Query export: filter & sort sama dengan findAll, tanpa paging. Di-stream
   * lewat cursor oleh ExportJobService, jadi tidak ditampung ke memori.
   */
  buildExportQuery(
    {
      search,
      filters,
      sort,
    }: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    db: Knex,
  ): Knex.QueryBuilder {
    return db(`${this.viewName} as ak`)
      .select([
        'ak.cabang',
        'ak.keterangan',
        'ak.nominal',
        'ak.container',
        'ak.text',
        'ak.modifiedby',
        db.raw("TO_CHAR(ak.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        db.raw("TO_CHAR(ak.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      ])
      .modify((qb) => this.applyFilters(qb, filters || {}, search))
      .modify((qb) => this.applySort(qb, sort?.sortBy, sort?.sortDirection));
  }

  /** Jumlah baris export (progres). Dari view karena filter memakai kolom join. */
  countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: Knex,
  ): Promise<number> {
    return this.countRows(filters || {}, search, db);
  }

  readonly exportSheet: ExportSheetDefinition = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN ASAL KAPAL',
      'Data Export',
    ],
    headers: [
      'NO.',
      'CABANG',
      'KETERANGAN',
      'NOMINAL',
      'CONTAINER',
      'STATUS AKTIF',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [5, 20, 30, 18, 20, 15, 20, 20, 20],
    columnFormats: [
      null,
      null,
      null,
      { numFmt: EXCEL_FORMAT.ANGKA_DESIMAL },
      null,
      null,
      null,
      null,
      null,
    ],
    mapRow: (row: AsalKapalExportRow, rowNumber: number) => [
      rowNumber,
      row.cabang,
      row.keterangan,
      toNumeric(row.nominal),
      row.container,
      row.text,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  /**
   * Export kecil untuk GET /asalkapal/export (tombol export di halaman viewer
   * laporan). Seluruh data ditampung di memori; export dari grid memakai job
   * background yang streaming.
   */
  async exportToExcel(data: AsalKapalExportRow[]): Promise<string> {
    const sheet = this.exportSheet;
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet(sheet.sheetName ?? 'Data Export');
    const lastCol = String.fromCharCode(64 + sheet.headers.length);
    const border = {
      top: { style: 'thin' as const },
      left: { style: 'thin' as const },
      bottom: { style: 'thin' as const },
      right: { style: 'thin' as const },
    };

    (sheet.titleLines ?? []).forEach((title, i) => {
      const rowNo = i + 1;
      worksheet.mergeCells(`A${rowNo}:${lastCol}${rowNo}`);
      const cell = worksheet.getCell(`A${rowNo}`);
      cell.value = title;
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.font = { name: 'Tahoma', size: i === 0 ? 14 : 10, bold: true };
    });

    sheet.headers.forEach((header, index) => {
      const cell = worksheet.getCell(5, index + 1);
      cell.value = header;
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFF00' },
      };
      cell.font = { bold: true, name: 'Tahoma', size: 10 };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = border;
    });

    data.forEach((row, rowIndex) => {
      sheet.mapRow(row, rowIndex + 1).forEach((value, colIndex) => {
        const cell = worksheet.getCell(rowIndex + 6, colIndex + 1);
        cell.value = value ?? '';
        cell.font = { name: 'Tahoma', size: 10 };
        cell.border = border;
        const numFmt = sheet.columnFormats?.[colIndex]?.numFmt;
        if (numFmt) {
          cell.numFmt = numFmt;
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        }
      });
    });

    (sheet.columnWidths ?? []).forEach((width, i) => {
      if (width) worksheet.getColumn(i + 1).width = width;
    });

    const tempDir = path.resolve(process.cwd(), 'tmp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    const tempFilePath = path.resolve(
      tempDir,
      `laporan_asalkapal_${Date.now()}.xlsx`,
    );
    await workbook.xlsx.writeFile(tempFilePath);
    return tempFilePath;
  }

  /** Data LaporanAsalKapal.mrt: baris view yang lolos filter & sort grid. */
  async loadReportData(
    params: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: Knex,
  ) {
    const rows = await this.buildExportQuery(params, db)
      .clearSelect()
      .select('ak.*');
    return withReportMeta(rows, {
      username,
      judullaporan,
      defaultTitle: 'Laporan Asal Kapal',
    });
  }
}
