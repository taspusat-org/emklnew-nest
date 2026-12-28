import {
  BadRequestException,
  ConflictException,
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
import {
  FindAllParams,
  WriteOptions,
} from 'src/common/interfaces/all.interface';
import { RedisService } from 'src/common/redis/redis.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { ExportSheetDefinition } from 'src/common/report/export-job.service';
import {
  calculateItemIndex,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';

type SortDirection = 'asc' | 'desc';
type GridFilters = Record<string, string | number | null | undefined>;

/** State grid yang ikut dikirim frontend bersama payload create/update. */
export interface RelasiGridState {
  search?: string;
  filters?: GridFilters;
  sortBy?: string;
  sortDirection?: string;
  limit?: number | string;
}

export interface RelasiExportRow {
  nama: string | null;
  statusrelasi_text: string | null;
  coagiro: string | null;
  coagiro_ket: string | null;
  coapiutang: string | null;
  coapiutang_ket: string | null;
  coahutang: string | null;
  coahutang_ket: string | null;
  statustitip_text: string | null;
  titipcabang: string | null;
  alamat: string | null;
  npwp: string | null;
  namapajak: string | null;
  alamatpajak: string | null;
  statusaktif_text: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface RelasiGridPosition {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, unknown[]>;
  totalPages: number;
  totalItems: number;
}

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

const isForeignKeyError = (error: any): boolean =>
  error?.code === '23503' ||
  /foreign key constraint/i.test(error?.message ?? '');

const coaLabel = (coa: string | null, ket: string | null): string =>
  [coa, ket].filter(Boolean).join(' - ');

@Injectable()
export class RelasiService {
  private readonly logger = new Logger(RelasiService.name);
  // Dipakai juga untuk redis key `relasi-page-<n>`.
  private readonly tableName = 'relasi';
  // View: relasi + teks/memo status, nama cabang titip & keterangan COA.
  private readonly viewName = 'vrelasi';

  // Kolom teks yang boleh difilter/dicari. Kunci query lain (mis. param milik
  // LookUp) diabaikan supaya tidak pernah menjadi nama kolom SQL.
  private static readonly TEXT_COLUMNS = [
    'nama',
    'titipcabang',
    'alamat',
    'npwp',
    'namapajak',
    'alamatpajak',
    'modifiedby',
  ];
  // Filter COA cocok dengan kode maupun keterangannya.
  private static readonly COA_COLUMNS: Readonly<
    Record<string, [string, string]>
  > = {
    coagiro_ket: ['coagiro', 'coagiro_ket'],
    coapiutang_ket: ['coapiutang', 'coapiutang_ket'],
    coahutang_ket: ['coahutang', 'coahutang_ket'],
  };
  // FilterOptions mengirim id parameter, bukan teks.
  private static readonly STATUS_COLUMNS = [
    'statusrelasi',
    'statustitip',
    'statusaktif',
  ];
  private static readonly STATUS_TEXT_COLUMNS = [
    'statusrelasi_text',
    'statustitip_text',
    'statusaktif_text',
  ];
  private static readonly DATE_COLUMNS = ['created_at', 'updated_at'];

  // Kunci sort grid -> kolom view. Status diurutkan menurut teksnya.
  private static readonly SORT_COLUMNS: Readonly<Record<string, string>> = {
    nama: 'nama',
    statusrelasi: 'statusrelasi_text',
    coagiro_ket: 'coagiro_ket',
    coapiutang_ket: 'coapiutang_ket',
    coahutang_ket: 'coahutang_ket',
    statustitip: 'statustitip_text',
    titipcabang: 'titipcabang',
    alamat: 'alamat',
    npwp: 'npwp',
    namapajak: 'namapajak',
    alamatpajak: 'alamatpajak',
    statusaktif: 'statusaktif_text',
    modifiedby: 'modifiedby',
    created_at: 'created_at',
    updated_at: 'updated_at',
  };
  private static readonly DEFAULT_SORT = 'nama';
  private static readonly DEFAULT_LIMIT = 50;
  private static readonly LOOKUP_LOCAL_MAX = 500;

  // Kolom tabel yang boleh ditulis. Teks di-uppercase; kolom referensi (id &
  // kode COA) case-sensitive sehingga tidak boleh diubah hurufnya.
  private static readonly WRITE_TEXT_COLUMNS = [
    'nama',
    'alamat',
    'npwp',
    'namapajak',
    'alamatpajak',
  ];
  private static readonly WRITE_REF_COLUMNS = [
    'statusrelasi',
    'coagiro',
    'coapiutang',
    'coahutang',
    'statustitip',
    'titipcabang_id',
    'statusaktif',
  ];

  constructor(
    // Wrapper RedisService: cache best-effort, tidak menggagalkan simpan saat
    // Redis mati.
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}

  private applyFilters(
    qb: Knex.QueryBuilder,
    filters: GridFilters = {},
    search?: string,
  ): void {
    const keyword = String(search ?? '').trim();
    if (keyword) {
      const like = `%${escapeLike(keyword)}%`;
      qb.where((query) => {
        [
          ...RelasiService.TEXT_COLUMNS,
          ...RelasiService.STATUS_TEXT_COLUMNS,
          ...Object.values(RelasiService.COA_COLUMNS).flat(),
        ].forEach((col) => {
          query.orWhere(`r.${col}`, 'ilike', like);
        });
        RelasiService.DATE_COLUMNS.forEach((col) => {
          query.orWhereRaw("TO_CHAR(r.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
            col,
            like,
          ]);
        });
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      if (rawValue === null || rawValue === undefined || rawValue === '') {
        return;
      }
      const value = String(rawValue);
      const like = `%${escapeLike(value)}%`;

      if (RelasiService.TEXT_COLUMNS.includes(key)) {
        qb.andWhere(`r.${key}`, 'ilike', like);
      } else if (hasOwn(RelasiService.COA_COLUMNS, key)) {
        const [codeCol, ketCol] = RelasiService.COA_COLUMNS[key];
        qb.andWhere((query) => {
          query
            .orWhere(`r.${codeCol}`, 'ilike', like)
            .orWhere(`r.${ketCol}`, 'ilike', like);
        });
      } else if (RelasiService.STATUS_COLUMNS.includes(key)) {
        qb.andWhere(`r.${key}`, value);
      } else if (RelasiService.STATUS_TEXT_COLUMNS.includes(key)) {
        qb.andWhere(`r.${key}`, 'ilike', like);
      } else if (RelasiService.DATE_COLUMNS.includes(key)) {
        qb.andWhereRaw("TO_CHAR(r.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
          key,
          like,
        ]);
      }
    });
  }

  private resolveSort(
    sortBy?: string,
    sortDirection?: string,
  ): { sortKey: string; col: string; dir: SortDirection } {
    const sortKey =
      sortBy && hasOwn(RelasiService.SORT_COLUMNS, sortBy)
        ? sortBy
        : RelasiService.DEFAULT_SORT;
    const dir: SortDirection =
      String(sortDirection ?? '').toLowerCase() === 'desc' ? 'desc' : 'asc';
    return {
      sortKey,
      col: `r.${RelasiService.SORT_COLUMNS[sortKey]}`,
      dir,
    };
  }

  private applySort(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const { col, dir } = this.resolveSort(sortBy, sortDirection);
    // id sebagai tie-breaker: urutan stabil antar halaman dan identik dengan
    // urutan di findPosition.
    qb.orderBy(col, dir).orderBy('r.id', 'asc');
  }

  private viewColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'r.id',
      'r.statusrelasi',
      'r.statusrelasi_text',
      'r.statusrelasi_memo',
      'r.nama',
      'r.coagiro',
      'r.coagiro_ket',
      'r.coapiutang',
      'r.coapiutang_ket',
      'r.coahutang',
      'r.coahutang_ket',
      'r.statustitip',
      'r.statustitip_text',
      'r.statustitip_memo',
      'r.titipcabang_id',
      'r.titipcabang',
      'r.alamat',
      'r.npwp',
      'r.namapajak',
      'r.alamatpajak',
      'r.statusaktif',
      'r.statusaktif_text',
      'r.statusaktif_memo',
      'r.info',
      'r.modifiedby',
      db.raw("TO_CHAR(r.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("TO_CHAR(r.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
    ];
  }

  /**
   * Hanya kolom yang dikirim pemanggil yang ditulis: emkl/pelayaran/shipper/
   * supplier memanggil create/update dengan sebagian kolom saja, dan kolom
   * yang tidak dikirim tidak boleh tertimpa null.
   */
  private buildWriteData(dto: Record<string, any>): Record<string, any> {
    const data: Record<string, any> = {};

    RelasiService.WRITE_TEXT_COLUMNS.forEach((col) => {
      if (dto[col] === undefined) return;
      data[col] =
        dto[col] === null ? null : String(dto[col]).trim().toUpperCase();
    });

    RelasiService.WRITE_REF_COLUMNS.forEach((col) => {
      if (dto[col] === undefined) return;
      const value = dto[col] === null ? '' : String(dto[col]).trim();
      // Lookup kosong mengirim ''; simpan NULL agar FK tidak menolaknya.
      data[col] = value === '' ? null : value;
    });

    if (dto.info !== undefined) data.info = dto.info;
    if (dto.modifiedby !== undefined) data.modifiedby = dto.modifiedby;

    return data;
  }

  private async findViewRow(id: string, db: Knex) {
    return db(`${this.viewName} as r`)
      .select(this.viewColumns(db))
      .where('r.id', id)
      .first();
  }

  private async countRows(
    filters: GridFilters,
    search: string | undefined,
    db: Knex,
  ): Promise<number> {
    const result = await db(`${this.viewName} as r`)
      .count('r.id as total')
      .modify((qb) => this.applyFilters(qb, filters, search))
      .first();
    return Number(result?.total ?? 0);
  }

  /** Query posisi (ROW_NUMBER) — dipisah agar SQL-nya bisa diuji. */
  buildPositionQuery(
    id: string,
    state: RelasiGridState,
    db: Knex,
  ): Knex.QueryBuilder {
    const { col, dir } = this.resolveSort(state.sortBy, state.sortDirection);
    // ORDER BY identik dengan applySort, jadi nilai kembar tetap menghasilkan
    // posisi yang sama persis dengan urutan grid.
    const ranked = db(`${this.viewName} as r`)
      .select(
        'r.id',
        db.raw(`ROW_NUMBER() OVER (ORDER BY ?? ${dir}, ?? asc) as posisi`, [
          col,
          'r.id',
        ]),
      )
      .modify((qb) => this.applyFilters(qb, state.filters || {}, state.search));

    return db(ranked.as('rk')).select('rk.posisi').where('rk.id', id).first();
  }

  /** Posisi (1-based) baris pada grid, atau 0 bila tidak lolos filter. */
  async findPosition(
    id: string,
    state: RelasiGridState,
    db: Knex,
  ): Promise<number> {
    const row = await this.buildPositionQuery(id, state, db);
    return Number(row?.posisi ?? 0);
  }

  /**
   * Window halaman di sekitar baris yang baru disimpan, supaya grid bisa
   * langsung memfokuskannya tanpa refetch. Window yang sama disimpan di redis
   * `relasi-page-<n>`.
   */
  private async buildGridPosition(
    id: string,
    state: RelasiGridState,
    db: Knex,
  ): Promise<RelasiGridPosition> {
    const filters = state.filters || {};
    const search = state.search || '';
    const limit =
      Number(state.limit) > 0
        ? Number(state.limit)
        : RelasiService.DEFAULT_LIMIT;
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

  /**
   * `withGridPosition` default false: emkl/pelayaran/shipper/supplier ikut
   * membuat relasi tanpa grid relasi yang menunggu. Hanya controller relasi
   * yang menyalakannya. `id` tetap di level atas karena dipakai pemanggil
   * bersarang sebagai relasi_id.
   */
  async create(dto: any, trx: Knex.Transaction, options: WriteOptions = {}) {
    const { withGridPosition = false } = options;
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

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD RELASI',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );

      if (!withGridPosition) {
        return { id, newItem };
      }

      const position = await this.buildGridPosition(id, dto, trx);
      return { id, newItem, ...position };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (isForeignKeyError(error)) {
        throw new BadRequestException(
          'Status, COA atau cabang titip yang dipilih tidak valid.',
        );
      }
      this.logger.error('Error creating relasi', error?.stack);
      throw new Error(`Error creating relasi: ${error?.message}`);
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
        if (total > RelasiService.LOOKUP_LOCAL_MAX) {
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

      const query = db(`${this.viewName} as r`)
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
        type: total > RelasiService.LOOKUP_LOCAL_MAX ? 'json' : 'local',
        total,
        pagination: {
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : 1,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error('Error fetching relasi data', error?.stack);
      throw new InternalServerErrorException('Failed to fetch relasi data');
    }
  }

  async getById(id: string, db: Knex) {
    const row = await this.findViewRow(id, db);
    if (!row) {
      throw new NotFoundException('Data Relasi tidak ditemukan');
    }
    return row;
  }

  async update(
    id: string,
    dto: any,
    trx: Knex.Transaction,
    options: WriteOptions = {},
  ) {
    const { withGridPosition = false } = options;
    try {
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        // Pemanggil bersarang mengandalkan no-op saat relasi_id-nya kosong.
        if (!withGridPosition) return undefined;
        throw new NotFoundException('Data Relasi tidak ditemukan');
      }

      const updateData = this.buildWriteData(dto);
      if (this.utilsService.hasChanges(updateData, existing)) {
        await trx(this.tableName)
          .where('id', id)
          .update({ ...updateData, updated_at: this.utilsService.getTime() });
      }

      const updatedItem = await this.findViewRow(id, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT RELASI',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );

      if (!withGridPosition) {
        return { updatedItem };
      }

      const position = await this.buildGridPosition(id, dto, trx);
      return { updatedItem, ...position };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (isForeignKeyError(error)) {
        throw new BadRequestException(
          'Status, COA atau cabang titip yang dipilih tidak valid.',
        );
      }
      this.logger.error('Error updating relasi', error?.stack);
      throw error;
    }
  }

  /** Tolak hapus bila relasi masih direferensikan master/transaksi lain. */
  async assertDeletable(id: string, trx: Knex.Transaction): Promise<void> {
    const used = await this.utilsService.findFirstReference(
      this.tableName,
      id,
      trx,
    );
    if (used) {
      throw new ConflictException(
        `Relasi tidak dapat dihapus karena masih digunakan pada tabel ${used.ref_table}.`,
      );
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
        return { status: 404, message: 'Data Relasi tidak ditemukan' };
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE RELASI',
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
      if (isForeignKeyError(error)) {
        throw new ConflictException(
          'Relasi tidak dapat dihapus karena masih digunakan pada transaksi lain.',
        );
      }
      this.logger.error('Error deleting relasi', error?.stack);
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
    return db(`${this.viewName} as r`)
      .select([
        'r.nama',
        'r.statusrelasi_text',
        'r.coagiro',
        'r.coagiro_ket',
        'r.coapiutang',
        'r.coapiutang_ket',
        'r.coahutang',
        'r.coahutang_ket',
        'r.statustitip_text',
        'r.titipcabang',
        'r.alamat',
        'r.npwp',
        'r.namapajak',
        'r.alamatpajak',
        'r.statusaktif_text',
        'r.modifiedby',
        db.raw("TO_CHAR(r.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        db.raw("TO_CHAR(r.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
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
      'LAPORAN RELASI',
      'Data Export',
    ],
    headers: [
      'NO.',
      'NAMA',
      'STATUS RELASI',
      'COA GIRO',
      'COA PIUTANG',
      'COA HUTANG',
      'STATUS TITIP',
      'TITIP CABANG',
      'ALAMAT',
      'NPWP',
      'NAMA PAJAK',
      'ALAMAT PAJAK',
      'STATUS AKTIF',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [
      5, 35, 15, 30, 30, 30, 12, 20, 40, 22, 30, 40, 15, 20, 20, 20,
    ],
    mapRow: (row: RelasiExportRow, rowNumber: number) => [
      rowNumber,
      row.nama,
      row.statusrelasi_text,
      coaLabel(row.coagiro, row.coagiro_ket),
      coaLabel(row.coapiutang, row.coapiutang_ket),
      coaLabel(row.coahutang, row.coahutang_ket),
      row.statustitip_text,
      row.titipcabang,
      row.alamat,
      row.npwp,
      row.namapajak,
      row.alamatpajak,
      row.statusaktif_text,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  /**
   * Export kecil untuk GET /relasi/export (tombol export di halaman viewer
   * laporan). Seluruh data ditampung di memori; export dari grid memakai job
   * background yang streaming.
   */
  async exportToExcel(data: RelasiExportRow[]): Promise<string> {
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
      `laporan_relasi_${Date.now()}.xlsx`,
    );
    await workbook.xlsx.writeFile(tempFilePath);
    return tempFilePath;
  }

  /** Data LaporanRelasi.mrt: baris view yang lolos filter & sort grid. */
  async loadReportData(
    params: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: Knex,
  ) {
    const rows = await this.buildExportQuery(params, db)
      .clearSelect()
      .select('r.*');
    return withReportMeta(rows, {
      username,
      judullaporan,
      defaultTitle: 'Laporan Relasi',
    });
  }
}
