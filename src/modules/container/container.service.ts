import {
  BadRequestException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  NotFoundException,
} from '@nestjs/common';
import { Column, Workbook } from 'exceljs';
import { Knex } from 'knex';
import { Column, Workbook } from 'exceljs';
import { Knex } from 'knex';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { ExportSheetDefinition } from 'src/common/report/export-job.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { ExportSheetDefinition } from 'src/common/report/export-job.service';
import {
  calculateItemIndex,
  getFetchedPages,
  UtilsService,
  uuidV7,
} from 'src/utils/utils.service';
import { CreateContainerDto } from './dto/create-container.dto';
import { UpdateContainerDto } from './dto/update-container.dto';

type Filters = Record<string, string | number | null | undefined>;
type QueryParams = Pick<FindAllParams, 'search' | 'filters' | 'sort'>;

/** Konteks grid yang ikut terkirim di body create/update ({...values, ...filters}). */
interface GridContext {
  search?: string;
  filters?: Filters;
  sortBy?: string;
  sortDirection?: string;
  limit?: number;
}

export interface ContainerRow {
  id: string;
  nama: string | null;
  keterangan: string | null;
  statusaktif: string | null;
  statusaktif_text: string | null;
  statusaktif_memo: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ContainerExportRow {
  nama: string | null;
  keterangan: string | null;
  statusaktif_text: string | null;
}

export interface ContainerListResult {
  data: ContainerRow[];
  type: 'json' | 'local';
  total: number;
  pagination: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
  };
}

interface GridWindow {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, ContainerRow[]>;
}
import { CreateContainerDto } from './dto/create-container.dto';
import { UpdateContainerDto } from './dto/update-container.dto';

type Filters = Record<string, string | number | null | undefined>;
type QueryParams = Pick<FindAllParams, 'search' | 'filters' | 'sort'>;

/** Konteks grid yang ikut terkirim di body create/update ({...values, ...filters}). */
interface GridContext {
  search?: string;
  filters?: Filters;
  sortBy?: string;
  sortDirection?: string;
  limit?: number;
}

export interface ContainerRow {
  id: string;
  nama: string | null;
  keterangan: string | null;
  statusaktif: string | null;
  statusaktif_text: string | null;
  statusaktif_memo: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ContainerExportRow {
  nama: string | null;
  keterangan: string | null;
  statusaktif_text: string | null;
}

export interface ContainerListResult {
  data: ContainerRow[];
  type: 'json' | 'local';
  total: number;
  pagination: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
  };
}

interface GridWindow {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, ContainerRow[]>;
}

@Injectable()
export class ContainerService {
  private readonly logger = new Logger(ContainerService.name);
  private readonly tableName = 'container';

  /** Key filter yang diterima dari grid. Key lain diabaikan (bukan 500). */
  private readonly FILTER_COLUMNS: readonly string[] = [
    'nama',
    'keterangan',
    'statusaktif',
    'modifiedby',
    'created_at',
    'updated_at',
  ];
  private readonly DATE_COLUMNS: readonly string[] = [
    'created_at',
    'updated_at',
  ];
  /** Kolom status: filter = id persis, search & sort = teks parameternya. */
  private readonly STATUS_TEXT: Readonly<Record<string, string>> = {
    statusaktif: 'statusaktif_text',
  };
  private readonly SORTABLE: ReadonlySet<string> = new Set([
    'nama',
    'keterangan',
    'statusaktif_text',
    'modifiedby',
    'created_at',
    'updated_at',
  ]);
  /** Kolom tabel lain yang menyimpan id container (tanpa FK di database). */
  private readonly REFERENCED_BY: readonly { table: string; column: string }[] =
    [
      { table: 'asalkapal', column: 'container_id' },
      { table: 'bookingorderanmuatan', column: 'container_id' },
      { table: 'consigneebiaya', column: 'container_id' },
      { table: 'consigneehargajual', column: 'container_id' },
      { table: 'hargatrucking', column: 'container_id' },
      { table: 'masterbiaya', column: 'container_id' },
      { table: 'orderanmuatan', column: 'container_id' },
    ];
  /** Kolom yang dibaca file export dan LaporanContainer.mrt. */
  private readonly EXPORT_COLUMNS: readonly string[] = [
    'u.nama',
    'u.keterangan',
    'u.statusaktif_text',
  ];

  constructor(
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}

  /**
   * Sumber data grid: container + teks/memo status aktif, dibungkus subquery
   * `u` supaya filter, sort, dan row_number memakai nama kolom yang sama
   * dengan key grid. Join langsung (bukan view) agar tidak butuh objek DB
   * tambahan.
   */
  private source(db: Knex): Knex.QueryBuilder {
    return db
      .select(
        'c.id',
        'c.nama',
        'c.keterangan',
        'c.statusaktif',
        'c.modifiedby',
        'c.created_at',
        'c.updated_at',
        'p.text as statusaktif_text',
        'p.memo as statusaktif_memo',
      )
      .from(`${this.tableName} as c`)
      .leftJoin('parameter as p', 'c.statusaktif', 'p.id')
      .as('u');
  }

  private applyFilters(
    qb: Knex.QueryBuilder,
    filters: Filters = {},
    qb: Knex.QueryBuilder,
    filters: Filters = {},
    search?: string,
  ): void {
    const keys = Object.keys(filters ?? {}).filter((k) =>
      this.FILTER_COLUMNS.includes(k),
    const keys = Object.keys(filters ?? {}).filter((k) =>
      this.FILTER_COLUMNS.includes(k),
    );
    const term = String(search ?? '').trim();
    const term = String(search ?? '').trim();

    if (term && keys.length > 0) {
      // Callback grup memakai `group`, bukan `qb`: statement yang ditambahkan
      // ke qb dari dalam callback tidak ikut ter-compile.
      qb.where((group) => {
        keys.forEach((key) => {
          if (this.DATE_COLUMNS.includes(key)) {
            group.orWhereRaw("to_char(u.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
              key,
              `%${term}%`,
    if (term && keys.length > 0) {
      // Callback grup memakai `group`, bukan `qb`: statement yang ditambahkan
      // ke qb dari dalam callback tidak ikut ter-compile.
      qb.where((group) => {
        keys.forEach((key) => {
          if (this.DATE_COLUMNS.includes(key)) {
            group.orWhereRaw("to_char(u.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
              key,
              `%${term}%`,
            ]);
          } else {
            group.orWhere(
              `u.${this.STATUS_TEXT[key] ?? key}`,
              'ilike',
              `%${term}%`,
            );
            group.orWhere(
              `u.${this.STATUS_TEXT[key] ?? key}`,
              'ilike',
              `%${term}%`,
            );
          }
        });
      });
    }

    keys.forEach((key) => {
      const raw = filters?.[key];
      if (raw === null || raw === undefined || raw === '') return;
      if (this.STATUS_TEXT[key]) {
        qb.andWhere(`u.${key}`, String(raw)); // FilterOptions mengirim id parameter
      } else if (this.DATE_COLUMNS.includes(key)) {
        qb.andWhereRaw("to_char(u.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
    keys.forEach((key) => {
      const raw = filters?.[key];
      if (raw === null || raw === undefined || raw === '') return;
      if (this.STATUS_TEXT[key]) {
        qb.andWhere(`u.${key}`, String(raw)); // FilterOptions mengirim id parameter
      } else if (this.DATE_COLUMNS.includes(key)) {
        qb.andWhereRaw("to_char(u.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
          key,
          `%${raw}%`,
          `%${raw}%`,
        ]);
      } else {
        qb.andWhere(`u.${key}`, 'ilike', `%${raw}%`);
        qb.andWhere(`u.${key}`, 'ilike', `%${raw}%`);
      }
    });
  }

  private resolveOrder(
    sortBy?: string,
    sortDirection?: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = String(sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const mapped = this.STATUS_TEXT[sortBy ?? ''] ?? sortBy ?? 'nama';
    return { col: this.SORTABLE.has(mapped) ? mapped : 'nama', dir };
  }

  /** id sebagai pengurut kedua: OFFSET di PG tidak stabil bila kolom sort tidak unik. */
  private applyOrder(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const { col, dir } = this.resolveOrder(sortBy, sortDirection);
    qb.orderBy(`u.${col}`, dir).orderBy('u.id', dir);
  }

  private buildInsertData(
    dto: CreateContainerDto,
    id: string,
  ): Record<string, unknown> {
    const now = this.utilsService.getTime();
  private resolveOrder(
    sortBy?: string,
    sortDirection?: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = String(sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const mapped = this.STATUS_TEXT[sortBy ?? ''] ?? sortBy ?? 'nama';
    return { col: this.SORTABLE.has(mapped) ? mapped : 'nama', dir };
  }

  /** id sebagai pengurut kedua: OFFSET di PG tidak stabil bila kolom sort tidak unik. */
  private applyOrder(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const { col, dir } = this.resolveOrder(sortBy, sortDirection);
    qb.orderBy(`u.${col}`, dir).orderBy('u.id', dir);
  }

  private buildInsertData(
    dto: CreateContainerDto,
    id: string,
  ): Record<string, unknown> {
    const now = this.utilsService.getTime();
    return {
      id,
      nama: String(dto.nama).trim().toUpperCase(),
      keterangan: String(dto.keterangan).trim().toUpperCase(),
      id,
      nama: String(dto.nama).trim().toUpperCase(),
      keterangan: String(dto.keterangan).trim().toUpperCase(),
      statusaktif: dto.statusaktif,
      modifiedby: dto.modifiedby ?? '',
      created_at: now,
      updated_at: now,
      modifiedby: dto.modifiedby ?? '',
      created_at: now,
      updated_at: now,
    };
  }

  /** Hanya kolom yang diedit form. */
  private buildUpdateData(dto: UpdateContainerDto): Record<string, unknown> {
    const data: Record<string, unknown> = {
      nama: String(dto.nama).trim().toUpperCase(),
      keterangan: String(dto.keterangan).trim().toUpperCase(),
      statusaktif: dto.statusaktif,
      modifiedby: dto.modifiedby ?? '',
    };
    return data;
  }

  private async assertNamaUnik(
    nama: string,
    db: Knex,
    excludeId?: string,
  ): Promise<void> {
    const query = db(this.tableName).whereRaw(
      'lower(trim(nama)) = lower(trim(?))',
      [nama],
    );
    if (excludeId) query.whereNot('id', excludeId);
    if (await query.first()) {
      // Bentuk array = issue per field; frontend memetakannya lewat path[0].
      throw new BadRequestException([
        { path: ['nama'], message: 'CONTAINER DENGAN NAMA INI SUDAH ADA' },
      ]);
    }
  }

  private async assertTidakDipakai(
    id: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    const viaFk = await this.utilsService.findFirstReference(
      this.tableName,
      id,
      trx,
    );
    const hit =
      viaFk?.ref_table ?? (await this.firstExplicitReference(id, trx));
    if (hit) {
      throw new ConflictException(
        `DATA TIDAK DAPAT DIHAPUS KARENA MASIH DIGUNAKAN DI ${hit.toUpperCase()}.`,
      );
    }
  }

  private async firstExplicitReference(
    id: string,
    trx: Knex.Transaction,
  ): Promise<string | null> {
    for (const ref of this.REFERENCED_BY) {
      if (await trx(ref.table).where(ref.column, id).first()) return ref.table;
    }
    return null;
  }

  private toHttpError(error: unknown, fallback: string): HttpException {
    if (error instanceof HttpException) return error;
    const code = (error as { code?: string })?.code;
    if (code === '23505') {
      // id berasal dari uuidV7, jadi pelanggaran unik praktis hanya di nama.
      return new BadRequestException([
        { path: ['nama'], message: 'CONTAINER DENGAN NAMA INI SUDAH ADA' },
      ]);
    }
    if (code === '23503') {
      return new ConflictException(
        'DATA TIDAK DAPAT DIHAPUS ATAU DIUBAH KARENA MASIH DIGUNAKAN PADA DATA LAIN.',
      );
    }
    this.logger.error(fallback, (error as Error)?.stack);
    return new InternalServerErrorException(fallback);
  }

  /**
   * Posisi baris `id` pada urutan & filter grid, lalu jendela 5 halaman di
   * sekitarnya. row_number() memakai ORDER BY yang sama dengan findAll, jadi
   * tie dan NULL diperlakukan identik tanpa kasus khusus. Menyortir seluruh
   * hasil filter: wajar untuk master kecil; untuk ratusan ribu baris ganti
   * dengan COUNT berbasis index + tie-break id.
   */
  private async buildGridWindow(
    id: string,
    ctx: GridContext,
    db: Knex,
  ): Promise<GridWindow> {
    const limit = Number(ctx.limit) > 0 ? Number(ctx.limit) : 50;
    const filters = ctx.filters ?? {};
    const search = ctx.search ?? '';
    const { col, dir } = this.resolveOrder(ctx.sortBy, ctx.sortDirection);

    const totalRow = await db
      .from(this.source(db))
      .count('u.id as total')
      .modify((qb) => this.applyFilters(qb, filters, search))
      .first();
    const totalItems = Number(totalRow?.total ?? 0);

    // `dir` berasal dari whitelist ('asc' | 'desc'), aman diinterpolasi.
    const ranked = db
      .from(this.source(db))
      .select(
        'u.id',
        db.raw(
          `row_number() over (order by u.?? ${dir}, u.id ${dir}) as posisi`,
          [col],
        ),
      )
      .modify((qb) => this.applyFilters(qb, filters, search))
      .as('x');
    const rankRow: { posisi?: string | number } | undefined = await db
      .from(ranked)
      .select('x.posisi')
      .where('x.id', id)
      .first();
    // Baris tidak lolos filter aktif -> tampilkan halaman 1.
    const posisi = Number(rankRow?.posisi ?? 1);

    const pageNumber = Math.max(1, Math.ceil(posisi / limit));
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
        sort: { sortBy: ctx.sortBy ?? 'nama', sortDirection: dir },
        isLookUp: false,
        useCustomOffset: true,
      },
      db,
    );
    const rows = result.data;
    const pagedData: Record<number, ContainerRow[]> = {};
    fetchedPages.forEach((p, i) => {
      pagedData[p] = rows.slice(i * limit, (i + 1) * limit);
    });
    const { zeroBasedIndex } = calculateItemIndex(posisi, fetchedPages, limit);

    return {
      itemIndex: Math.max(0, zeroBasedIndex),
      pageNumber,
      fetchedPages,
      pagedData,
    };
  }

  async create(
    dto: CreateContainerDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { newItem: ContainerRow }> {
    try {
      // DTO sudah mengecek di luar transaksi; ini menutup celah antar request.
      await this.assertNamaUnik(dto.nama, trx);

      const id = await uuidV7(trx);
      await trx(this.tableName).insert(this.buildInsertData(dto, id));
      const newItem: ContainerRow = await trx
        .from(this.source(trx))
        .where('u.id', id)
        .first();
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD CONTAINER',
          idtrans: id,
          nobuktitrans: id,
          idtrans: id,
          nobuktitrans: id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: dto.modifiedby,
          modifiedby: dto.modifiedby,
        },
        trx,
      );
      return { newItem, ...grid };
      return { newItem, ...grid };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENYIMPAN DATA CONTAINER.');
    }
  }

  async findAll(params: FindAllParams, db: Knex): Promise<ContainerListResult> {
    const { search, filters, pagination, sort, isLookUp, useCustomOffset } =
      params;
      throw this.toHttpError(error, 'GAGAL MENYIMPAN DATA CONTAINER.');
    }
  }

  async findAll(params: FindAllParams, db: Knex): Promise<ContainerListResult> {
    const { search, filters, pagination, sort, isLookUp, useCustomOffset } =
      params;
    try {
      const page = Number(pagination?.page) || 1;
      const limit = Number(pagination?.limit) || 0; // 0 = tanpa limit

      const countRow = await db
        .from(this.source(db))
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      const total = Number(countRow?.total ?? 0);
      const total = Number(countRow?.total ?? 0);

      // LookUp pindah ke mode endpoint bila data terlalu besar untuk Redux.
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

      const query = db
        .from(this.source(db))
        .select([
          'u.id',
          'u.nama',
          'u.keterangan',
          'u.statusaktif',
          'u.statusaktif_text',
          'u.statusaktif_memo',
          'u.modifiedby',
          db.raw(
            "to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
          ),
          db.raw(
            "to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
          ),
        ])
        .modify((qb) => this.applyFilters(qb, filters, search))
        .modify((qb) => this.applyOrder(qb, sort?.sortBy, sort?.sortDirection));

      if (limit > 0) {
        const offset =
          useCustomOffset && pagination?.customOffset !== undefined
            ? pagination.customOffset
            : (page - 1) * limit;
        const offset =
          useCustomOffset && pagination?.customOffset !== undefined
            ? pagination.customOffset
            : (page - 1) * limit;
        query.offset(offset).limit(limit);
      }

      const data: ContainerRow[] = await query;
      const data: ContainerRow[] = await query;
      return {
        data,
        type: total > 500 ? 'json' : 'local',
        type: total > 500 ? 'json' : 'local',
        total,
        pagination: {
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : 1,
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : 1,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error(
        'Gagal mengambil data container',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException('GAGAL MENGAMBIL DATA CONTAINER.');
      this.logger.error(
        'Gagal mengambil data container',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException('GAGAL MENGAMBIL DATA CONTAINER.');
    }
  }

  async update(
    id: string,
    dto: UpdateContainerDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { updatedItem: ContainerRow }> {
    try {
      const existing: Record<string, unknown> | undefined = await trx(
        this.tableName,
      )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException('DATA CONTAINER TIDAK DITEMUKAN.');
  async update(
    id: string,
    dto: UpdateContainerDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { updatedItem: ContainerRow }> {
    try {
      const existing: Record<string, unknown> | undefined = await trx(
        this.tableName,
      )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException('DATA CONTAINER TIDAK DITEMUKAN.');
      }

      await this.assertNamaUnik(dto.nama, trx, id);

      const changes = this.buildUpdateData(dto);
      if (this.utilsService.hasChanges(changes, existing)) {
        await trx(this.tableName)
          .where('id', id)
          .update({ ...changes, updated_at: this.utilsService.getTime() });
      await this.assertNamaUnik(dto.nama, trx, id);

      const changes = this.buildUpdateData(dto);
      if (this.utilsService.hasChanges(changes, existing)) {
        await trx(this.tableName)
          .where('id', id)
          .update({ ...changes, updated_at: this.utilsService.getTime() });
      }

      const updatedItem: ContainerRow = await trx
        .from(this.source(trx))
        .where('u.id', id)
        .first();
      const grid = await this.buildGridWindow(id, dto, trx);

      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT CONTAINER',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: dto.modifiedby,
          datajson: JSON.stringify(updatedItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );
      return { updatedItem, ...grid };
      return { updatedItem, ...grid };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENGUBAH DATA CONTAINER.');
    }
  }

  async delete(
    id: string,
    trx: Knex.Transaction,
    modifiedby: string,
  ): Promise<{
    status: number;
    message: string;
    deletedData: Record<string, unknown>;
  }> {
      throw this.toHttpError(error, 'GAGAL MENGUBAH DATA CONTAINER.');
    }
  }

  async delete(
    id: string,
    trx: Knex.Transaction,
    modifiedby: string,
  ): Promise<{
    status: number;
    message: string;
    deletedData: Record<string, unknown>;
  }> {
    try {
      const existing: Record<string, unknown> | undefined = await trx(
      const existing: Record<string, unknown> | undefined = await trx(
        this.tableName,
      )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException('DATA CONTAINER TIDAK DITEMUKAN.');
      }

      await this.assertTidakDipakai(id, trx);
      await trx(this.tableName).where('id', id).delete();
      )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException('DATA CONTAINER TIDAK DITEMUKAN.');
      }

      await this.assertTidakDipakai(id, trx);
      await trx(this.tableName).where('id', id).delete();

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE CONTAINER',
          idtrans: id,
          nobuktitrans: id,
          idtrans: id,
          nobuktitrans: id,
          aksi: 'DELETE',
          datajson: JSON.stringify(existing),
          modifiedby,
          datajson: JSON.stringify(existing),
          modifiedby,
        },
        trx,
      );
      return {
        status: 200,
        message: 'Data deleted successfully',
        deletedData: existing,
      };
      return {
        status: 200,
        message: 'Data deleted successfully',
        deletedData: existing,
      };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENGHAPUS DATA CONTAINER.');
    }
  }

  /**
   * Query export: filter & sort yang sama dengan findAll, tanpa paging, hanya
   * kolom export. Dipisah supaya jalur background bisa memakai `.stream()`.
   */
  buildExportQuery(
    { search, filters, sort }: QueryParams,
    db: Knex,
  ): Knex.QueryBuilder {
    return db
      .from(this.source(db))
      .select(this.EXPORT_COLUMNS)
      .modify((qb) => this.applyFilters(qb, filters ?? {}, search))
      .modify((qb) => this.applyOrder(qb, sort?.sortBy, sort?.sortDirection));
  }

  /** Dihitung dari VIEW: search mencari ke kolom *_text yang hanya ada di view. */
  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: Knex,
  ): Promise<number> {
    const result = await db
      .from(this.source(db))
      .count('u.id as total')
      .modify((qb) => this.applyFilters(qb, filters ?? {}, search))
      .first();
    return Number(result?.total ?? 0);
  }

  /** Data LaporanContainer.mrt: baris yang lolos filter & sort grid. */
  async loadReportData(
    params: QueryParams,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: Knex,
  ): Promise<Record<string, string | null>[]> {
    const rows: ContainerExportRow[] = await this.buildExportQuery(params, db);

    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return rows.map((row) => ({
      ...row,
      text: row.statusaktif_text, // nama field yang dibaca LaporanContainer.mrt
      judullaporan: judullaporan ?? 'Laporan Container',
      usercetak: username,
      tglcetak,
      judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  /** Definisi sheet export background (streaming). */
  readonly exportSheet: ExportSheetDefinition = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN CONTAINER',
      'Data Export',
    ],
    headers: ['NO.', 'NAMA', 'KETERANGAN', 'STATUS AKTIF'],
    columnWidths: [6, 30, 40, 20],
    mapRow: (row: ContainerExportRow, rowNumber: number) => [
      rowNumber,
      row.nama,
      row.keterangan,
      row.statusaktif_text,
    ],
  };

  /**
   * Workbook di memori untuk GET /container/export (masih dipakai viewer STTB).
   * Jalur background memakai exportSheet + ExportJobService.
   */
  async buildExcelBuffer(rows: ContainerExportRow[]): Promise<Buffer> {
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet('Data Export');
    const thin = { style: 'thin' as const };
    const border = { top: thin, left: thin, bottom: thin, right: thin };

    ['A1:D1', 'A2:D2', 'A3:D3'].forEach((range) => worksheet.mergeCells(range));
    (this.exportSheet.titleLines ?? []).forEach((title, i) => {
      const cell = worksheet.getCell(`A${i + 1}`);
      cell.value = title;
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.font = { name: 'Tahoma', size: i === 0 ? 14 : 10, bold: true };
    const thin = { style: 'thin' as const };
    const border = { top: thin, left: thin, bottom: thin, right: thin };

    ['A1:D1', 'A2:D2', 'A3:D3'].forEach((range) => worksheet.mergeCells(range));
    (this.exportSheet.titleLines ?? []).forEach((title, i) => {
      const cell = worksheet.getCell(`A${i + 1}`);
      cell.value = title;
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.font = { name: 'Tahoma', size: i === 0 ? 14 : 10, bold: true };
    });

    this.exportSheet.headers.forEach((header, index) => {
    this.exportSheet.headers.forEach((header, index) => {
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
      cell.border = border;
    });

    rows.forEach((row, rowIndex) => {
      this.exportSheet.mapRow(row, rowIndex + 1).forEach((value, colIndex) => {
        const cell = worksheet.getCell(rowIndex + 6, colIndex + 1);
    rows.forEach((row, rowIndex) => {
      this.exportSheet.mapRow(row, rowIndex + 1).forEach((value, colIndex) => {
        const cell = worksheet.getCell(rowIndex + 6, colIndex + 1);
        cell.value = value ?? '';
        cell.font = { name: 'Tahoma', size: 10 };
        cell.alignment = {
          horizontal: colIndex === 0 ? 'right' : 'left',
          vertical: 'middle',
        };
        cell.border = border;
        cell.border = border;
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

    return Buffer.from(await workbook.xlsx.writeBuffer());
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
