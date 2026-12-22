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
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import {
  EXCEL_FORMAT,
  ExportSheetDefinition,
} from 'src/common/report/export-job.service';
import { LocksService } from 'src/modules/locks/locks.service';
import {
  PanjarDetailPayload,
  PanjarDetailRow,
  PanjarmuatandetailService,
} from 'src/modules/panjarmuatandetail/panjarmuatandetail.service';
import { RunningNumberService } from 'src/modules/running-number/running-number.service';
import {
  calculateItemIndex,
  formatDateToSQL,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';
import { CreatePanjarHeaderDto } from './dto/create-panjarheader.dto';
import { UpdatePanjarHeaderDto } from './dto/update-panjarheader.dto';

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

/** Satu baris grid header. Tanggal berupa teks, angka berupa teks numeric pg. */
export interface PanjarHeaderRow {
  id: string;
  nobukti: string;
  tglbukti: string | null;
  jenisorder_id: string | null;
  jenisorder_nama: string | null;
  biayaemkl_id: string | null;
  biayaemkl_nama: string | null;
  keterangan: string | null;
  total: string;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface PanjarHeaderExportRow {
  nobukti: string;
  tglbukti: string | null;
  jenisorder_nama: string | null;
  biayaemkl_nama: string | null;
  keterangan: string | null;
  total: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface PanjarHeaderListResult {
  data: PanjarHeaderRow[];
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
  pagedData: Record<number, PanjarHeaderRow[]>;
}

/** Kolom header yang diedit form (selain id/nobukti/statusformat/created_at). */
interface HeaderData {
  tglbukti: string | null; // YYYY-MM-DD
  jenisorder_id: string;
  biayaemkl_id: string;
  keterangan: string;
  modifiedby: string;
}

export interface CheckValidasiResult {
  status: 'success' | 'failed';
  message: string;
}

/** Grup/subgrup parameter format nomor bukti (running number). */
const NOMOR_GRP = 'NOMOR PANJAR BIAYA';
const NOMOR_SUBGRP = 'NOMOR PANJAR BIAYA';

/** Lama kunci edit, sama dengan LocksService.forceEdit (5 menit). */
const LOCK_MINUTES = 5;

const DEFAULT_SORT = 'nobukti';

/**
 * FK tabel panjarheader -> field form yang nilainya tidak ditemukan. Di DB
 * pengembangan setiap FK ada dua kali (versi `FK_…` NOT VALID dan `fk_…`),
 * jadi nama constraint dicocokkan dalam huruf kecil.
 */
const FK_FIELD: Readonly<Record<string, { path: string; message: string }>> = {
  fk_panjarheader_jenisorder_id_jenisorderan: {
    path: 'jenisorder_id',
    message: 'JENIS ORDER YANG DIPILIH TIDAK DITEMUKAN',
  },
  fk_panjarheader_biayaemkl_id_biayaemkl: {
    path: 'biayaemkl_id',
    message: 'BIAYA EMKL YANG DIPILIH TIDAK DITEMUKAN',
  },
};

@Injectable()
export class PanjarheaderService {
  private readonly logger = new Logger(PanjarheaderService.name);
  private readonly tableName = 'panjarheader';
  private readonly viewName = 'vpanjarheader';

  private readonly TEXT_COLUMNS: readonly string[] = [
    'nobukti',
    'jenisorder_nama',
    'biayaemkl_nama',
    'keterangan',
    'modifiedby',
  ];
  /** Kolom tanggal (timestamptz bernilai tengah malam), tampil 'DD-MM-YYYY'. */
  private readonly DATE_COLUMNS: readonly string[] = ['tglbukti'];
  private readonly DATETIME_COLUMNS: readonly string[] = [
    'created_at',
    'updated_at',
  ];
  /** Kolom numeric: dicari sebagai teks angka tanpa pemisah ribuan. */
  private readonly NUMERIC_COLUMNS: readonly string[] = ['total'];
  /** Key filter kolom yang diterima dari grid. Key lain diabaikan (bukan 500). */
  private readonly FILTER_COLUMNS: readonly string[] = [
    ...this.TEXT_COLUMNS,
    ...this.DATE_COLUMNS,
    ...this.DATETIME_COLUMNS,
    ...this.NUMERIC_COLUMNS,
  ];
  /** sortBy berupa id diurutkan menurut namanya. */
  private readonly SORT_ALIAS: Readonly<Record<string, string>> = {
    jenisorder_id: 'jenisorder_nama',
    biayaemkl_id: 'biayaemkl_nama',
  };
  private readonly SORTABLE: ReadonlySet<string> = new Set(this.FILTER_COLUMNS);

  constructor(
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
    private readonly panjarmuatandetailService: PanjarmuatandetailService,
  ) {}

  /**
   * Sumber data grid/report/export: view `vpanjarheader` (panjarheader + nama
   * jenis order & biaya EMKL + `total` = SUM nominal detail), migration
   * `20261205000003_create_vpanjar.ts`. Dialiaskan `u`. Tulis tetap ke tabel.
   */
  private source(): string {
    return `${this.viewName} as u`;
  }

  private rowColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.id',
      'u.nobukti',
      db.raw("to_char(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
      'u.jenisorder_id',
      'u.jenisorder_nama',
      'u.biayaemkl_id',
      'u.biayaemkl_nama',
      'u.keterangan',
      'u.total',
      'u.modifiedby',
      db.raw("to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
    ];
  }

  private exportColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.nobukti',
      db.raw("to_char(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
      'u.jenisorder_nama',
      'u.biayaemkl_nama',
      'u.keterangan',
      'u.total',
      'u.modifiedby',
      db.raw("to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
    ];
  }

  private findRow(id: string, db: Knex): Promise<PanjarHeaderRow | undefined> {
    return db
      .from(this.source())
      .select(this.rowColumns(db))
      .where('u.id', id)
      .first();
  }

  /**
   * Periode grid (FilterGrid): `tglDari` / `tglSampai` berformat DD-MM-YYYY,
   * masing-masing berdiri sendiri. Rentang setengah terbuka [dari, sampai+1)
   * supaya index tglbukti terpakai dan jam (bila ada) tidak terpotong.
   * Tanggal tidak valid diabaikan.
   */
  private applyPeriode(qb: Knex.QueryBuilder, filters: Filters = {}): void {
    const dari = formatDateToSQL(String(filters?.tglDari ?? ''));
    const sampai = formatDateToSQL(String(filters?.tglSampai ?? ''));
    if (dari) qb.andWhereRaw('u.tglbukti >= ?::date', [dari]);
    if (sampai) qb.andWhereRaw('u.tglbukti < ?::date + 1', [sampai]);
  }

  /** Satu kondisi pencarian/filter untuk `key` (sudah lolos whitelist). */
  private matchColumn(
    qb: Knex.QueryBuilder,
    key: string,
    value: string,
    mode: 'and' | 'or',
  ): void {
    const where = mode === 'and' ? 'andWhereRaw' : 'orWhereRaw';
    if (this.DATE_COLUMNS.includes(key)) {
      qb[where]("to_char(u.??, 'DD-MM-YYYY') ilike ?", [
        key,
        `%${escapeLike(value)}%`,
      ]);
    } else if (this.DATETIME_COLUMNS.includes(key)) {
      qb[where]("to_char(u.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
        key,
        `%${escapeLike(value)}%`,
      ]);
    } else if (this.NUMERIC_COLUMNS.includes(key)) {
      const digits = value.replace(/,/g, '');
      if (!digits) return;
      qb[where]('u.??::text ilike ?', [key, `%${escapeLike(digits)}%`]);
    } else {
      qb[where]('u.?? ilike ?', [key, `%${escapeLike(value)}%`]);
    }
  }

  private applyFilters(
    qb: Knex.QueryBuilder,
    filters: Filters = {},
    search?: string,
  ): void {
    this.applyPeriode(qb, filters);

    const keys = Object.keys(filters ?? {}).filter((k) =>
      this.FILTER_COLUMNS.includes(k),
    );
    const term = String(search ?? '').trim();

    if (term && keys.length > 0) {
      // Callback grup memakai `group`, bukan `qb`: statement yang ditambahkan
      // ke qb dari dalam callback tidak ikut ter-compile.
      qb.where((group) => {
        keys.forEach((key) => this.matchColumn(group, key, term, 'or'));
      });
    }

    keys.forEach((key) => {
      const raw = filters?.[key];
      if (raw === null || raw === undefined || raw === '') return;
      this.matchColumn(qb, key, String(raw).trim(), 'and');
    });
  }

  private resolveOrder(
    sortBy?: string,
    sortDirection?: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = String(sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const key = sortBy ?? DEFAULT_SORT;
    const mapped = this.SORT_ALIAS[key] ?? key;
    return { col: this.SORTABLE.has(mapped) ? mapped : DEFAULT_SORT, dir };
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

  /** Nilai header yang disimpan; DTO sudah memvalidasi, pipe tidak mentransformasi. */
  private toHeaderData(dto: CreatePanjarHeaderDto): HeaderData {
    return {
      tglbukti: formatDateToSQL(dto.tglbukti),
      // id referensi disimpan apa adanya (uuid text, case-sensitive).
      jenisorder_id: String(dto.jenisorder_id).trim(),
      biayaemkl_id: String(dto.biayaemkl_id).trim(),
      keterangan: String(dto.keterangan).trim().toUpperCase(),
      modifiedby: dto.modifiedby ?? '',
    };
  }

  private toDetailPayload(
    dto: CreatePanjarHeaderDto,
    nobukti: string,
    modifiedby: string,
  ): PanjarDetailPayload[] {
    return (dto.details ?? []).map((row) => ({
      id: row.id,
      nobukti,
      orderanmuatan_nobukti: row.orderanmuatan_nobukti,
      estimasi: row.estimasi,
      nominal: row.nominal,
      keterangan: row.keterangan ?? null,
      modifiedby,
    }));
  }

  /** Jenis order & biaya EMKL harus ada; error ditempel di field-nya. */
  private async assertReferensiAda(
    data: HeaderData,
    trx: Knex.Transaction,
  ): Promise<void> {
    const issues: { path: string[]; message: string }[] = [];
    if (
      !(await trx('jenisorder').where('id', data.jenisorder_id).first('id'))
    ) {
      issues.push({
        path: ['jenisorder_id'],
        message: FK_FIELD.fk_panjarheader_jenisorder_id_jenisorderan.message,
      });
    }
    if (!(await trx('biayaemkl').where('id', data.biayaemkl_id).first('id'))) {
      issues.push({
        path: ['biayaemkl_id'],
        message: FK_FIELD.fk_panjarheader_biayaemkl_id_biayaemkl.message,
      });
    }
    if (issues.length) throw new BadRequestException(issues);
  }

  /** Parameter format nomor bukti; hasil .first() selalu dicek. */
  private async getFormatNomor(
    trx: Knex.Transaction,
  ): Promise<{ id: string; grp: string; subgrp: string }> {
    const format = await trx('parameter')
      .select('id', 'grp', 'subgrp')
      .where({ grp: NOMOR_GRP, subgrp: NOMOR_SUBGRP })
      .first();
    if (!format) {
      throw new InternalServerErrorException(
        `PARAMETER ${NOMOR_GRP} TIDAK DITEMUKAN. HUBUNGI ADMIN.`,
      );
    }
    return {
      id: String(format.id),
      grp: String(format.grp),
      subgrp: String(format.subgrp),
    };
  }

  // ─── Lock edit ─────────────────────────────────────────────────────────────

  /** Kunci edit milik pengguna LAIN yang belum kedaluwarsa (5 menit). */
  private activeLockByOther(
    id: string,
    username: string,
    db: Knex,
  ): Promise<{ editing_by: string } | undefined> {
    // Kedaluwarsa dihitung di DB (editing_at timestamptz vs now()), bebas
    // dari zona waktu server aplikasi.
    return db('locks')
      .select('editing_by')
      .where({ table: this.tableName, tableid: id })
      .whereNot('editing_by', username)
      .whereRaw(`editing_at > now() - interval '${LOCK_MINUTES} minutes'`)
      .first();
  }

  private async assertTidakDikunci(
    id: string,
    username: string,
    db: Knex,
  ): Promise<void> {
    const lock = await this.activeLockByOther(id, username, db);
    if (lock) {
      throw new ConflictException(
        `DATA SEDANG DIEDIT OLEH ${String(lock.editing_by).toUpperCase()}. ` +
          `COBA LAGI DALAM ${LOCK_MINUTES} MENIT.`,
      );
    }
  }

  /**
   * Validasi sebelum EDIT/DELETE dibuka di frontend.
   * - EDIT  : ambil kunci edit (LocksService.forceEdit, 5 menit).
   * - DELETE: tolak bila sedang dikunci pengguna lain.
   */
  async checkValidasi(
    aksi: string,
    id: string,
    username: string,
    trx: Knex.Transaction,
  ): Promise<CheckValidasiResult> {
    try {
      const exists = await trx(this.tableName).where('id', id).first('id');
      if (!exists) {
        return { status: 'failed', message: 'DATA PANJAR TIDAK DITEMUKAN.' };
      }

      if (aksi === 'EDIT') {
        // locks.tableid bertipe text; signature LocksService lama memakai number.
        const result = await this.locksService.forceEdit(
          this.tableName,
          id as unknown as number,
          username,
          trx,
        );
        return {
          status: result?.status === 'success' ? 'success' : 'failed',
          message: String(result?.message ?? ''),
        };
      }

      if (aksi === 'DELETE') {
        const lock = await this.activeLockByOther(id, username, trx);
        return lock
          ? {
              status: 'failed',
              message: `DATA SEDANG DIEDIT OLEH ${String(lock.editing_by).toUpperCase()}.`,
            }
          : { status: 'success', message: 'Data aman untuk dihapus.' };
      }

      return { status: 'failed', message: 'AKSI TIDAK DIKENAL.' };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MEMERIKSA DATA PANJAR.', 'simpan');
    }
  }

  // ─── Error ─────────────────────────────────────────────────────────────────

  /**
   * Error PG -> HTTP. 23503 saat simpan berarti id referensi tidak ada (field
   * ditentukan dari nama constraint); 23505 = nomor bukti kembar (race running
   * number antar request).
   */
  private toHttpError(
    error: unknown,
    fallback: string,
    aksi: 'simpan' | 'hapus',
  ): HttpException {
    if (error instanceof HttpException) return error;
    const { code, constraint } = (error ?? {}) as {
      code?: string;
      constraint?: string;
    };
    if (code === '23505') {
      return new ConflictException(
        'NOMOR BUKTI SUDAH DIPAKAI TRANSAKSI LAIN. SILAKAN SIMPAN ULANG.',
      );
    }
    if (code === '23503') {
      if (aksi === 'hapus') {
        return new ConflictException(
          'DATA TIDAK DAPAT DIHAPUS KARENA MASIH DIGUNAKAN PADA DATA LAIN.',
        );
      }
      const field = FK_FIELD[String(constraint ?? '').toLowerCase()];
      return field
        ? new BadRequestException([
            { path: [field.path], message: field.message },
          ])
        : new BadRequestException(
            'DATA REFERENSI YANG DIPILIH TIDAK DITEMUKAN.',
          );
    }
    this.logger.error(fallback, (error as Error)?.stack);
    return new InternalServerErrorException(fallback);
  }

  // ─── Posisi grid ───────────────────────────────────────────────────────────

  /**
   * Posisi baris `id` pada urutan & filter grid, lalu jendela 5 halaman di
   * sekitarnya. row_number() memakai ORDER BY yang sama dengan findAll, jadi
   * tie dan NULL diperlakukan identik tanpa kasus khusus.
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
      .from(this.source())
      .count('u.id as total')
      .modify((qb) => this.applyFilters(qb, filters, search))
      .first();
    const totalItems = Number(totalRow?.total ?? 0);

    // `dir` berasal dari whitelist ('asc' | 'desc'), aman diinterpolasi.
    const ranked = db
      .from(this.source())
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
    // Baris tidak lolos filter aktif (mis. tglbukti di luar periode) -> halaman 1.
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
        sort: { sortBy: ctx.sortBy ?? DEFAULT_SORT, sortDirection: dir },
        isLookUp: false,
        useCustomOffset: true,
      },
      db,
    );
    const rows = result.data;
    const pagedData: Record<number, PanjarHeaderRow[]> = {};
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

  // ─── CRUD ──────────────────────────────────────────────────────────────────

  async create(
    dto: CreatePanjarHeaderDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { newItem: PanjarHeaderRow }> {
    try {
      const data = this.toHeaderData(dto);
      await this.assertReferensiAda(data, trx);

      const format = await this.getFormatNomor(trx);
      const nobukti = await this.runningNumberService.generateRunningNumber(
        trx,
        format.grp,
        format.subgrp,
        this.tableName,
        String(data.tglbukti),
      );

      const id = await uuidV7(trx);
      const now = this.utilsService.getTime();
      await trx(this.tableName).insert({
        id,
        nobukti,
        ...data,
        statusformat: format.id,
        created_at: now,
        updated_at: now,
      });

      await this.panjarmuatandetailService.create(
        this.toDetailPayload(dto, nobukti, data.modifiedby),
        id,
        trx,
      );

      const newItem = (await this.findRow(id, trx)) as PanjarHeaderRow;
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD PANJAR BIAYA',
          idtrans: id,
          nobuktitrans: nobukti,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: data.modifiedby,
        },
        trx,
      );
      return { newItem, ...grid };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENYIMPAN DATA PANJAR.', 'simpan');
    }
  }

  async findAll(
    params: FindAllParams,
    db: Knex,
  ): Promise<PanjarHeaderListResult> {
    const { search, filters, pagination, sort, isLookUp, useCustomOffset } =
      params;
    try {
      const page = Number(pagination?.page) || 1;
      const requestedLimit = Number(pagination?.limit) || 0; // 0 = tanpa limit

      const countRow = await db
        .from(this.source())
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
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

      const limit = isLookUp ? 0 : requestedLimit;

      const query = db
        .from(this.source())
        .select(this.rowColumns(db))
        .modify((qb) => this.applyFilters(qb, filters, search))
        .modify((qb) => this.applyOrder(qb, sort?.sortBy, sort?.sortDirection));

      if (limit > 0) {
        const offset =
          useCustomOffset && pagination?.customOffset !== undefined
            ? pagination.customOffset
            : (page - 1) * limit;
        query.offset(offset).limit(limit);
      }

      const data: PanjarHeaderRow[] = await query;
      return {
        data,
        type: total > 500 ? 'json' : 'local',
        total,
        pagination: {
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : 1,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error('Gagal mengambil data panjar', (error as Error)?.stack);
      throw new InternalServerErrorException('GAGAL MENGAMBIL DATA PANJAR.');
    }
  }

  /** Satu bukti panjar: header + seluruh rinciannya (urutan input). */
  async findOne(
    id: string,
    db: Knex,
  ): Promise<{ data: PanjarHeaderRow; details: PanjarDetailRow[] }> {
    try {
      const header = await this.findRow(id, db);
      if (!header) throw new NotFoundException('DATA PANJAR TIDAK DITEMUKAN.');

      const { data: details } = await this.panjarmuatandetailService.findAll(
        id,
        {
          pagination: { page: 1, limit: 0 },
          sort: { sortBy: 'created_at', sortDirection: 'asc' },
        },
        db,
      );
      return { data: header, details };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENGAMBIL DATA PANJAR.', 'simpan');
    }
  }

  async update(
    id: string,
    dto: UpdatePanjarHeaderDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { updatedItem: PanjarHeaderRow }> {
    try {
      // tglbukti sebagai teks 'YYYY-MM-DD' supaya hasChanges membandingkan
      // nilai yang sebanding dengan hasil formatDateToSQL.
      const existing: Record<string, unknown> | undefined = await trx(
        this.tableName,
      )
        .select(
          'nobukti',
          trx.raw("to_char(tglbukti, 'YYYY-MM-DD') as tglbukti"),
          'jenisorder_id',
          'biayaemkl_id',
          'keterangan',
        )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException('DATA PANJAR TIDAK DITEMUKAN.');
      }

      const data = this.toHeaderData(dto);
      await this.assertTidakDikunci(id, data.modifiedby, trx);
      await this.assertReferensiAda(data, trx);

      // Nomor bukti tidak pernah berubah, apa pun isi body.
      const nobukti = String(existing.nobukti);
      const detail = await this.panjarmuatandetailService.create(
        this.toDetailPayload(dto, nobukti, data.modifiedby),
        id,
        trx,
      );

      const { modifiedby, ...fields } = data;
      const headerChanged = this.utilsService.hasChanges(fields, existing);
      const detailChanged =
        detail.inserted + detail.updated + detail.deleted > 0;
      if (headerChanged || detailChanged) {
        // Hanya kolom form; info, statusformat, created_at tidak tersentuh.
        await trx(this.tableName)
          .where('id', id)
          .update({
            ...fields,
            modifiedby,
            updated_at: this.utilsService.getTime(),
          });
      }

      // Kunci edit milik pengguna ini dilepas begitu tersimpan.
      await trx('locks')
        .where({ table: this.tableName, tableid: id, editing_by: modifiedby })
        .delete();

      const updatedItem = (await this.findRow(id, trx)) as PanjarHeaderRow;
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT PANJAR BIAYA',
          idtrans: id,
          nobuktitrans: nobukti,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby,
        },
        trx,
      );
      return { updatedItem, ...grid };
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENGUBAH DATA PANJAR.', 'simpan');
    }
  }

  async delete(
    id: string,
    trx: Knex.Transaction,
    modifiedby: string,
  ): Promise<{
    status: number;
    message: string;
    deletedData: PanjarHeaderRow;
  }> {
    try {
      const existing = await this.findRow(id, trx);
      if (!existing) {
        throw new NotFoundException('DATA PANJAR TIDAK DITEMUKAN.');
      }
      await this.assertTidakDikunci(id, modifiedby, trx);

      await this.panjarmuatandetailService.deleteByHeader(
        id,
        existing.nobukti,
        modifiedby,
        trx,
      );
      await trx(this.tableName).where('id', id).delete();
      await trx('locks').where({ table: this.tableName, tableid: id }).delete();

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE PANJAR BIAYA',
          idtrans: id,
          nobuktitrans: existing.nobukti,
          aksi: 'DELETE',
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
    } catch (error) {
      throw this.toHttpError(error, 'GAGAL MENGHAPUS DATA PANJAR.', 'hapus');
    }
  }

  // ─── Report & export ───────────────────────────────────────────────────────

  /**
   * Data PanjarHeader.mrt: satu baris per rincian, kolom header diulang di
   * setiap baris (header band membaca baris pertama). Panjar tanpa rincian
   * tetap tercetak satu baris header.
   */
  async loadReportData(
    id: string,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: Knex,
  ): Promise<Record<string, string | number | null>[]> {
    const { data: header, details } = await this.findOne(id, db);

    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    const base = {
      id: header.id,
      nobukti: header.nobukti,
      tglbukti: header.tglbukti,
      jenisorder_id: header.jenisorder_id,
      biayaemkl_id: header.biayaemkl_id,
      keterangan: header.keterangan,
      // Nama field yang dibaca template lama (LaporanPanjar.mrt).
      jenisorderan_nama: header.jenisorder_nama,
      biayaemkl_nama: header.biayaemkl_nama,
      total: Number(header.total ?? 0),
      judullaporan: judullaporan ?? 'LAPORAN PANJAR BIAYA',
      usercetak: username,
      tglcetak,
      judul: 'PT. TRANSPORINDO AGUNG SEJAHTERA',
    };

    if (!details.length) {
      return [
        {
          ...base,
          orderanmuatan_nobukti: null,
          estimasi: null,
          nominal: null,
          keterangan_detail: null,
        },
      ];
    }

    // Kolom template bertipe Decimal: kirim angka (Sum di footer).
    return details.map((row) => ({
      ...base,
      orderanmuatan_nobukti: row.orderanmuatan_nobukti,
      estimasi: Number(row.estimasi ?? 0),
      nominal: Number(row.nominal ?? 0),
      keterangan_detail: row.keterangan,
    }));
  }

  /**
   * Query export: filter (periode + kolom + search) & sort yang sama dengan
   * findAll, tanpa paging. Dipisah supaya jalur background bisa `.stream()`.
   */
  buildExportQuery(
    { search, filters, sort }: QueryParams,
    db: Knex,
  ): Knex.QueryBuilder {
    return db
      .from(this.source())
      .select(this.exportColumns(db))
      .modify((qb) => this.applyFilters(qb, filters ?? {}, search))
      .modify((qb) => this.applyOrder(qb, sort?.sortBy, sort?.sortDirection));
  }

  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: Knex,
  ): Promise<number> {
    const result = await db
      .from(this.source())
      .count('u.id as total')
      .modify((qb) => this.applyFilters(qb, filters ?? {}, search))
      .first();
    return Number(result?.total ?? 0);
  }

  /** Definisi sheet export background (streaming). */
  readonly exportSheet: ExportSheetDefinition = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN PANJAR BIAYA',
      'Data Export',
    ],
    headers: [
      'NO.',
      'NO BUKTI',
      'TGL BUKTI',
      'JENIS ORDER',
      'BIAYA EMKL',
      'KETERANGAN',
      'TOTAL',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [6, 22, 14, 20, 30, 40, 18, 16, 20, 20],
    columnFormats: [
      null,
      null,
      { numFmt: EXCEL_FORMAT.TANGGAL, align: 'center' },
      null,
      null,
      null,
      { numFmt: EXCEL_FORMAT.ANGKA_DESIMAL },
      null,
      { numFmt: EXCEL_FORMAT.TANGGAL_JAM, align: 'center' },
      { numFmt: EXCEL_FORMAT.TANGGAL_JAM, align: 'center' },
    ],
    totalRow: { label: 'TOTAL', sumColumns: [6] },
    mapRow: (row: PanjarHeaderExportRow, rowNumber: number) => [
      rowNumber,
      row.nobukti,
      row.tglbukti,
      row.jenisorder_nama,
      row.biayaemkl_nama,
      row.keterangan,
      row.total,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };
}
