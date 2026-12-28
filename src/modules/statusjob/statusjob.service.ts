import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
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
  calculateItemIndex,
  formatDateToSQL,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';
import { CreateStatusjobDto } from './dto/create-statusjob.dto';
import { GroupStatusjobDto } from './dto/group-statusjob.dto';
import { UpdateStatusjobDto } from './dto/update-statusjob.dto';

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

/**
 * Satu kelompok status job: (tglstatus, jenisorder_id, statusjob). `tglstatus`
 * berformat YYYY-MM-DD. Tabel `statusjob` tidak punya header; kelompok ini
 * adalah "dokumen" yang dibuka, diedit, dikunci, dan dihapus sekaligus.
 */
export interface StatusJobGroup {
  tglstatus: string;
  jenisorder_id: string;
  statusjob: string;
}

/** Satu baris grid header (satu kelompok). `id` = kunci kelompok. */
export interface StatusJobGroupRow {
  id: string;
  tglstatus: string;
  jenisorder_id: string;
  jenisorder_nama: string | null;
  statusjob: string;
  statusjob_nama: string | null;
}

/** Satu baris grid detail (satu job dalam kelompok). */
export interface StatusJobDetailRow {
  id: string;
  statusjob: string;
  statusjob_nama: string | null;
  job: string | null;
  tglstatus: string | null;
  jenisorder_id: string | null;
  jenisorder_nama: string | null;
  keterangan: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
  job_nama: string | null;
  tglorder: string | null;
  nocontainer: string | null;
  noseal: string | null;
  shipper_id: string | null;
  shipper_nama: string | null;
  nosp: string | null;
  lokasistuffing: string | null;
  lokasistuffing_nama: string | null;
}

interface ListResult<T> {
  data: T[];
  type: 'json' | 'local';
  total: number;
  pagination: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
  };
}

export type StatusJobGroupListResult = ListResult<StatusJobGroupRow>;
export type StatusJobDetailListResult = ListResult<StatusJobDetailRow>;

interface GridWindow {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, StatusJobGroupRow[]>;
}

export interface CheckValidasiResult {
  status: 'success' | 'failed';
  message: string;
}

/** Info kelompok untuk judul export (tanggal DD-MM-YYYY, nama jenis & status). */
export interface StatusJobExportGroup {
  tglstatus: string;
  jenisorder_nama: string | null;
  statusjob_nama: string | null;
}

/** Status yang diinput user di layar Status Job (MASUK GUDANG, TURUN DEPO, ...). */
const GRP_INPUT = 'DATA STATUS JOB';
/** Status yang ditulis sistem saat approval orderan (TGL BOOKING). */
const GRP_SISTEM = 'STATUS JOB';
const TEXT_TGL_BOOKING = 'TGL BOOKING';

/** Lama kunci edit, sama dengan LocksService.forceEdit (5 menit). */
const LOCK_MINUTES = 5;

const DEFAULT_SORT_GROUP = 'tglstatus';
const DEFAULT_SORT_DETAIL = 'job_nama';

/**
 * FK tabel statusjob -> field form. Di DB pengembangan setiap FK ada dua kali
 * (versi `FK_…` NOT VALID dan `fk_…`), jadi nama constraint dicocokkan dalam
 * huruf kecil.
 */
const FK_FIELD: Readonly<Record<string, { path: string; message: string }>> = {
  fk_statusjob_jenisorderan: {
    path: 'jenisorder_id',
    message: 'JENIS ORDERAN YANG DIPILIH TIDAK DITEMUKAN',
  },
  fk_statusjob_statusjob_parameter: {
    path: 'statusjob',
    message: 'JENIS STATUS JOB YANG DIPILIH TIDAK DITEMUKAN',
  },
};

/** Nilai id dari query/body; '', 'null', 'undefined' dianggap tidak dipilih. */
const cleanId = (value: unknown): string | null => {
  const text = String(value ?? '').trim();
  return !text || text === 'null' || text === 'undefined' ? null : text;
};

const pad = (n: number): string => String(n).padStart(2, '0');

@Injectable()
export class StatusjobService {
  private readonly logger = new Logger(StatusjobService.name);
  private readonly tableName = 'statusjob';
  private readonly viewName = 'vstatusjob';
  private readonly groupViewName = 'vstatusjobgrup';

  /** Kolom filter grid header; key lain diabaikan (bukan 500). */
  private readonly GROUP_FILTER_COLUMNS: readonly string[] = ['tglstatus'];
  private readonly GROUP_SORTABLE: ReadonlySet<string> = new Set([
    'tglstatus',
    'jenisorder_nama',
    'statusjob_nama',
  ]);

  private readonly DETAIL_TEXT_COLUMNS: readonly string[] = [
    'job_nama',
    'nocontainer',
    'noseal',
    'shipper_nama',
    'nosp',
    'lokasistuffing_nama',
    'keterangan',
  ];
  /** Kolom tanggal (date), tampil 'DD-MM-YYYY'. */
  private readonly DETAIL_DATE_COLUMNS: readonly string[] = ['tglorder'];
  private readonly DETAIL_FILTER_COLUMNS: readonly string[] = [
    ...this.DETAIL_TEXT_COLUMNS,
    ...this.DETAIL_DATE_COLUMNS,
  ];
  /** Key filter lama frontend (`*_text`) -> kolom view. */
  private readonly DETAIL_FILTER_ALIAS: Readonly<Record<string, string>> = {
    job_text: 'job_nama',
    shipper_text: 'shipper_nama',
    lokasistuffing_text: 'lokasistuffing_nama',
  };
  private readonly DETAIL_SORTABLE: ReadonlySet<string> = new Set([
    ...this.DETAIL_FILTER_COLUMNS,
    'modifiedby',
    'created_at',
    'updated_at',
  ]);

  constructor(
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly logTrailService: LogtrailService,
  ) {}

  /**
   * Sumber data detail/report/export: view `vstatusjob` (statusjob + parameter
   * + jenisorder + orderanmuatan + orderanheader + shipper + hargatrucking),
   * migration `20261217000001_create_vstatusjob.ts`. Dialiaskan `u`. Tulis
   * tetap ke tabel.
   */
  private source(): string {
    return `${this.viewName} as u`;
  }

  /** Sumber grid header: view `vstatusjobgrup` (satu baris per kelompok), alias `u`. */
  private sourceGrup(): string {
    return `${this.groupViewName} as u`;
  }

  // ─── Kunci & kelompok ──────────────────────────────────────────────────────

  /** Kunci kelompok = `vstatusjobgrup.id` = `locks.tableid`. */
  private groupKey(group: StatusJobGroup): string {
    return `${group.tglstatus}|${group.jenisorder_id}|${group.statusjob}`;
  }

  /** Body/query kelompok -> kelompok bertanggal SQL. Tanggal tak valid = 400. */
  private toGroup(dto: GroupStatusjobDto): StatusJobGroup {
    const tglstatus = formatDateToSQL(dto.tglstatus);
    if (!tglstatus) {
      throw new BadRequestException([
        { path: ['tglstatus'], message: 'TANGGAL TIDAK VALID (DD-MM-YYYY)' },
      ]);
    }
    return {
      tglstatus,
      jenisorder_id: String(dto.jenisorder_id).trim(),
      statusjob: String(dto.statusjob).trim(),
    };
  }

  private groupColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.id',
      db.raw("to_char(u.tglstatus, 'DD-MM-YYYY') as tglstatus"),
      'u.jenisorder_id',
      'u.jenisorder_nama',
      'u.statusjob',
      'u.statusjob_nama',
    ];
  }

  private detailColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.id',
      'u.statusjob',
      'u.statusjob_nama',
      'u.job',
      db.raw("to_char(u.tglstatus, 'DD-MM-YYYY') as tglstatus"),
      'u.jenisorder_id',
      'u.jenisorder_nama',
      'u.keterangan',
      'u.modifiedby',
      db.raw("to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      'u.job_nama',
      db.raw("to_char(u.tglorder, 'DD-MM-YYYY') as tglorder"),
      'u.nocontainer',
      'u.noseal',
      'u.shipper_id',
      'u.shipper_nama',
      'u.nosp',
      'u.lokasistuffing',
      'u.lokasistuffing_nama',
    ];
  }

  private exportColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.job_nama',
      db.raw("to_char(u.tglorder, 'DD-MM-YYYY') as tglorder"),
      'u.nocontainer',
      'u.noseal',
      'u.shipper_nama',
      'u.nosp',
      'u.lokasistuffing_nama',
      'u.keterangan',
    ];
  }

  private findGroupRow(
    key: string,
    db: Knex,
  ): Promise<StatusJobGroupRow | undefined> {
    return db
      .from(this.sourceGrup())
      .select(this.groupColumns(db))
      .where('u.id', key)
      .first();
  }

  // ─── Filter & urutan: grid header ──────────────────────────────────────────

  /**
   * Filter grid header. Hanya status 'DATA STATUS JOB' (TGL BOOKING milik
   * sistem tidak tampil/bisa diubah dari sini). Jenis order & jenis status
   * WAJIB dipilih — tanpa itu satu tanggal bisa muncul berkali-kali tanpa
   * pembeda — jadi bila salah satunya kosong hasilnya kosong. Periode
   * (`tglDari`/`tglSampai`, DD-MM-YYYY) masing-masing berdiri sendiri.
   */
  private applyGroupFilters(
    qb: Knex.QueryBuilder,
    filters: Filters = {},
    search?: string,
  ): void {
    qb.where('u.statusjob_grp', GRP_INPUT);

    const jenis = cleanId(filters?.jenisOrderan);
    const status = cleanId(filters?.jenisStatusJob);
    if (!jenis || !status) {
      qb.whereRaw('1 = 0');
      return;
    }
    qb.andWhere('u.jenisorder_id', jenis).andWhere('u.statusjob', status);

    const dari = formatDateToSQL(String(filters?.tglDari ?? ''));
    const sampai = formatDateToSQL(String(filters?.tglSampai ?? ''));
    if (dari) qb.andWhereRaw('u.tglstatus >= ?::date', [dari]);
    if (sampai) qb.andWhereRaw('u.tglstatus <= ?::date', [sampai]);

    const term = String(search ?? '').trim();
    if (term) {
      qb.andWhereRaw("to_char(u.tglstatus, 'DD-MM-YYYY') ilike ?", [
        `%${escapeLike(term)}%`,
      ]);
    }

    this.GROUP_FILTER_COLUMNS.forEach((key) => {
      const raw = filters?.[key];
      if (raw === null || raw === undefined || raw === '') return;
      qb.andWhereRaw("to_char(u.??, 'DD-MM-YYYY') ilike ?", [
        key,
        `%${escapeLike(String(raw).trim())}%`,
      ]);
    });
  }

  private resolveGroupOrder(
    sortBy?: string,
    sortDirection?: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = String(sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const key = sortBy ?? DEFAULT_SORT_GROUP;
    return {
      col: this.GROUP_SORTABLE.has(key) ? key : DEFAULT_SORT_GROUP,
      dir,
    };
  }

  /** id sebagai pengurut kedua: OFFSET di PG tidak stabil bila kolom sort tidak unik. */
  private applyGroupOrder(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const { col, dir } = this.resolveGroupOrder(sortBy, sortDirection);
    qb.orderBy(`u.${col}`, dir).orderBy('u.id', dir);
  }

  // ─── Filter & urutan: grid detail ──────────────────────────────────────────

  private canonicalDetailKey(key: string): string {
    return this.DETAIL_FILTER_ALIAS[key] ?? key;
  }

  /** Satu kondisi pencarian/filter detail untuk `key` (sudah lolos whitelist). */
  private matchDetailColumn(
    qb: Knex.QueryBuilder,
    key: string,
    value: string,
    mode: 'and' | 'or',
  ): void {
    const where = mode === 'and' ? 'andWhereRaw' : 'orWhereRaw';
    if (this.DETAIL_DATE_COLUMNS.includes(key)) {
      qb[where]("to_char(u.??, 'DD-MM-YYYY') ilike ?", [
        key,
        `%${escapeLike(value)}%`,
      ]);
    } else {
      qb[where]('u.?? ilike ?', [key, `%${escapeLike(value)}%`]);
    }
  }

  /**
   * Filter detail satu tanggal. Status 'DATA STATUS JOB' saja; jenis order &
   * jenis status menyaring kelompok bila diisi.
   */
  private applyDetailFilters(
    qb: Knex.QueryBuilder,
    tglstatus: string,
    filters: Filters = {},
    search?: string,
  ): void {
    qb.where('u.statusjob_grp', GRP_INPUT).andWhereRaw(
      'u.tglstatus = ?::date',
      [tglstatus],
    );

    const jenis = cleanId(filters?.jenisOrderan);
    const status = cleanId(filters?.jenisStatusJob);
    if (jenis) qb.andWhere('u.jenisorder_id', jenis);
    if (status) qb.andWhere('u.statusjob', status);

    const term = String(search ?? '').trim();
    if (term) {
      // Callback grup memakai `group`, bukan `qb`: statement yang ditambahkan
      // ke qb dari dalam callback tidak ikut ter-compile.
      qb.andWhere((group) => {
        this.DETAIL_FILTER_COLUMNS.forEach((key) =>
          this.matchDetailColumn(group, key, term, 'or'),
        );
      });
    }

    Object.entries(filters ?? {}).forEach(([rawKey, raw]) => {
      const key = this.canonicalDetailKey(rawKey);
      if (!this.DETAIL_FILTER_COLUMNS.includes(key)) return;
      if (raw === null || raw === undefined || raw === '') return;
      this.matchDetailColumn(qb, key, String(raw).trim(), 'and');
    });
  }

  private resolveDetailOrder(
    sortBy?: string,
    sortDirection?: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = String(sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const key = this.canonicalDetailKey(sortBy ?? DEFAULT_SORT_DETAIL);
    return {
      col: this.DETAIL_SORTABLE.has(key) ? key : DEFAULT_SORT_DETAIL,
      dir,
    };
  }

  private applyDetailOrder(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const { col, dir } = this.resolveDetailOrder(sortBy, sortDirection);
    qb.orderBy(`u.${col}`, dir).orderBy('u.id', dir);
  }

  // ─── Lock edit ─────────────────────────────────────────────────────────────

  /** Kunci edit milik pengguna LAIN yang belum kedaluwarsa (5 menit). */
  private activeLockByOther(
    key: string,
    username: string,
    db: Knex,
  ): Promise<{ editing_by: string } | undefined> {
    // Kedaluwarsa dihitung di DB (editing_at timestamptz vs now()), bebas dari
    // zona waktu server aplikasi.
    return db('locks')
      .select('editing_by')
      .where({ table: this.tableName, tableid: key })
      .whereNot('editing_by', username)
      .whereRaw(`editing_at > now() - interval '${LOCK_MINUTES} minutes'`)
      .first();
  }

  private async assertTidakDikunci(
    key: string,
    username: string,
    db: Knex,
  ): Promise<void> {
    const lock = await this.activeLockByOther(key, username, db);
    if (lock) {
      throw new ConflictException(
        `DATA SEDANG DIEDIT OLEH ${String(lock.editing_by).toUpperCase()}. ` +
          `COBA LAGI DALAM ${LOCK_MINUTES} MENIT.`,
      );
    }
  }

  /**
   * Validasi sebelum EDIT/DELETE dibuka di frontend.
   * - EDIT  : ambil kunci edit kelompok (LocksService.forceEdit, 5 menit).
   * - DELETE: tolak bila kelompok sedang dikunci pengguna lain.
   */
  async checkValidasi(
    aksi: string,
    dto: GroupStatusjobDto,
    username: string,
    trx: Knex.Transaction,
  ): Promise<CheckValidasiResult> {
    try {
      const group = this.toGroup(dto);
      const key = this.groupKey(group);

      const exists = await this.findGroupRow(key, trx);
      if (!exists) {
        return {
          status: 'failed',
          message: 'DATA STATUS JOB TIDAK DITEMUKAN.',
        };
      }

      if (aksi === 'EDIT') {
        // locks.tableid bertipe text; signature LocksService lama memakai number.
        const result = await this.locksService.forceEdit(
          this.tableName,
          key as unknown as number,
          username,
          trx,
        );
        return {
          status: result?.status === 'success' ? 'success' : 'failed',
          message: String(result?.message ?? ''),
        };
      }

      if (aksi === 'DELETE') {
        const lock = await this.activeLockByOther(key, username, trx);
        return lock
          ? {
              status: 'failed',
              message: `DATA SEDANG DIEDIT OLEH ${String(lock.editing_by).toUpperCase()}.`,
            }
          : { status: 'success', message: 'Data aman untuk dihapus.' };
      }

      return { status: 'failed', message: 'AKSI TIDAK DIKENAL.' };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MEMERIKSA DATA STATUS JOB.',
        'simpan',
      );
    }
  }

  // ─── Error ─────────────────────────────────────────────────────────────────

  /**
   * Error PG -> HTTP. 23503 saat simpan berarti id referensi tidak ada (field
   * ditentukan dari nama constraint); saat hapus berarti masih dipakai.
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

  // ─── Validasi data ─────────────────────────────────────────────────────────

  /**
   * Jenis order harus ada, jenis status harus berstatus 'DATA STATUS JOB' dan
   * milik jenis order itu (subgrp `ORDERAN<NAMA JENIS ORDER>`). Error ditempel
   * di field-nya.
   */
  private async assertReferensiAda(
    group: StatusJobGroup,
    trx: Knex.Transaction,
  ): Promise<{ statusNama: string }> {
    const jenis = await trx('jenisorder')
      .where('id', group.jenisorder_id)
      .first('id', 'nama');
    const status = await trx('parameter')
      .where('id', group.statusjob)
      .first('id', 'grp', 'subgrp', 'text');

    const issues: { path: string[]; message: string }[] = [];
    if (!jenis) {
      issues.push({
        path: ['jenisorder_id'],
        message: FK_FIELD.fk_statusjob_jenisorderan.message,
      });
    }
    if (!status || String(status.grp).toUpperCase() !== GRP_INPUT) {
      issues.push({
        path: ['statusjob'],
        message: FK_FIELD.fk_statusjob_statusjob_parameter.message,
      });
    } else if (
      jenis &&
      String(status.subgrp).toUpperCase() !==
        `ORDERAN${String(jenis.nama).toUpperCase()}`
    ) {
      issues.push({
        path: ['statusjob'],
        message: `JENIS STATUS JOB ${String(status.text).toUpperCase()} TIDAK TERSEDIA UNTUK JENIS ORDERAN ${String(jenis.nama).toUpperCase()}`,
      });
    }
    if (issues.length) throw new BadRequestException(issues);
    return { statusNama: String(status?.text ?? '') };
  }

  /**
   * Setiap job harus orderan muatan yang ada, dan belum punya status yang
   * sama (di tanggal mana pun) di luar baris kelompok ini sendiri
   * (`ownIds`: baris yang sedang diedit/diganti).
   */
  private async assertJobValid(
    group: StatusJobGroup,
    jobs: string[],
    ownIds: string[],
    statusNama: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    const found: { id: string }[] = await trx('orderanmuatan')
      .whereIn('id', jobs)
      .select('id');
    const foundIds = new Set(found.map((r) => String(r.id)));
    if (jobs.some((job) => !foundIds.has(job))) {
      throw new BadRequestException('JOB YANG DIPILIH TIDAK DITEMUKAN.');
    }

    const dup: { job_nama: string | null; tglstatus: string }[] = await trx(
      `${this.tableName} as s`,
    )
      .join('orderanmuatan as c', 'c.id', 's.job')
      .select(
        'c.nobukti as job_nama',
        trx.raw("to_char(s.tglstatus, 'DD-MM-YYYY') as tglstatus"),
      )
      .where('s.statusjob', group.statusjob)
      .whereIn('s.job', jobs)
      .modify((qb) => {
        if (ownIds.length) qb.whereNotIn('s.id', ownIds);
      })
      .limit(1);
    if (dup.length) {
      throw new BadRequestException(
        `JOB ${String(dup[0].job_nama ?? '').toUpperCase()} SUDAH MEMILIKI STATUS ` +
          `${statusNama.toUpperCase()} PADA TANGGAL ${dup[0].tglstatus}.`,
      );
    }
  }

  // ─── Posisi grid ───────────────────────────────────────────────────────────

  /**
   * Posisi kelompok `key` pada urutan & filter grid header, lalu jendela 5
   * halaman di sekitarnya. row_number() memakai ORDER BY yang sama dengan
   * findAll, jadi tie diperlakukan identik tanpa kasus khusus.
   */
  private async buildGridWindow(
    key: string,
    ctx: GridContext,
    db: Knex,
  ): Promise<GridWindow> {
    const limit = Number(ctx.limit) > 0 ? Number(ctx.limit) : 50;
    const filters = ctx.filters ?? {};
    const search = ctx.search ?? '';
    const { col, dir } = this.resolveGroupOrder(ctx.sortBy, ctx.sortDirection);

    const totalRow = await db
      .from(this.sourceGrup())
      .count('u.id as total')
      .modify((qb) => this.applyGroupFilters(qb, filters, search))
      .first();
    const totalItems = Number(totalRow?.total ?? 0);

    // `dir` berasal dari whitelist ('asc' | 'desc'), aman diinterpolasi.
    const ranked = db
      .from(this.sourceGrup())
      .select(
        'u.id',
        db.raw(
          `row_number() over (order by u.?? ${dir}, u.id ${dir}) as posisi`,
          [col],
        ),
      )
      .modify((qb) => this.applyGroupFilters(qb, filters, search))
      .as('x');
    const rankRow: { posisi?: string | number } | undefined = await db
      .from(ranked)
      .select('x.posisi')
      .where('x.id', key)
      .first();
    // Kelompok tidak lolos filter aktif (mis. jenis status lain) -> halaman 1.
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
        sort: { sortBy: ctx.sortBy ?? DEFAULT_SORT_GROUP, sortDirection: dir },
        isLookUp: false,
        useCustomOffset: true,
      },
      db,
    );
    const rows = result.data;
    const pagedData: Record<number, StatusJobGroupRow[]> = {};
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

  /**
   * Tambah job ke kelompok (tglstatus, jenisorder_id, statusjob). Bila
   * kelompok itu sudah ada, job baru masuk ke kelompok yang sama (seperti
   * sebelumnya), selama kelompok tidak sedang diedit pengguna lain.
   */
  async create(
    dto: CreateStatusjobDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { newItem: StatusJobGroupRow }> {
    try {
      const group = this.toGroup(dto);
      const key = this.groupKey(group);
      const modifiedby = dto.modifiedby ?? '';

      await this.assertTidakDikunci(key, modifiedby, trx);
      const { statusNama } = await this.assertReferensiAda(group, trx);
      const jobs = dto.details.map((row) => String(row.job).trim());
      await this.assertJobValid(group, jobs, [], statusNama, trx);

      const now = this.utilsService.getTime();
      for (const row of dto.details) {
        const record = {
          id: await uuidV7(trx),
          statusjob: group.statusjob,
          job: String(row.job).trim(),
          tglstatus: group.tglstatus,
          keterangan: String(row.keterangan).trim().toUpperCase(),
          jenisorder_id: group.jenisorder_id,
          modifiedby,
          created_at: now,
          updated_at: now,
        };
        await trx(this.tableName).insert(record);
        await this.logTrailService.create(
          {
            namatabel: this.tableName,
            postingdari: 'ADD STATUS JOB',
            idtrans: record.id,
            nobuktitrans: record.id,
            aksi: 'ADD',
            datajson: JSON.stringify(record),
            modifiedby,
          },
          trx,
        );
      }

      const newItem = (await this.findGroupRow(key, trx)) as StatusJobGroupRow;
      const grid = await this.buildGridWindow(key, dto, trx);
      return { newItem, ...grid };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MENYIMPAN DATA STATUS JOB.',
        'simpan',
      );
    }
  }

  /** Grid header: satu baris per kelompok. */
  async findAll(
    params: FindAllParams,
    db: Knex,
  ): Promise<StatusJobGroupListResult> {
    const { search, filters, pagination, sort, useCustomOffset } = params;
    try {
      const page = Number(pagination?.page) || 1;
      const limit = Number(pagination?.limit) || 0; // 0 = tanpa limit

      const countRow = await db
        .from(this.sourceGrup())
        .count('u.id as total')
        .modify((qb) => this.applyGroupFilters(qb, filters, search))
        .first();
      const total = Number(countRow?.total ?? 0);

      const query = db
        .from(this.sourceGrup())
        .select(this.groupColumns(db))
        .modify((qb) => this.applyGroupFilters(qb, filters, search))
        .modify((qb) =>
          this.applyGroupOrder(qb, sort?.sortBy, sort?.sortDirection),
        );

      if (limit > 0) {
        const offset =
          useCustomOffset && pagination?.customOffset !== undefined
            ? pagination.customOffset
            : (page - 1) * limit;
        query.offset(offset).limit(limit);
      }

      const data: StatusJobGroupRow[] = await query;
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
      this.logger.error(
        'Gagal mengambil data status job',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA STATUS JOB.',
      );
    }
  }

  /**
   * Grid detail: job-job pada satu tanggal (disaring jenis order & jenis
   * status bila dikirim). Tanpa `limit` seluruh baris dikembalikan.
   */
  async findDetail(
    tglstatus: string,
    params: FindAllParams,
    db: Knex,
  ): Promise<StatusJobDetailListResult> {
    const { search, filters, pagination, sort } = params;
    try {
      const tgl = formatDateToSQL(String(tglstatus ?? '').trim());
      if (!tgl) {
        throw new BadRequestException('TANGGAL TIDAK VALID (DD-MM-YYYY).');
      }
      const page = Number(pagination?.page) || 1;
      const limit = Number(pagination?.limit) || 0; // 0 = tanpa limit

      const countRow = await db
        .from(this.source())
        .count('u.id as total')
        .modify((qb) => this.applyDetailFilters(qb, tgl, filters, search))
        .first();
      const total = Number(countRow?.total ?? 0);

      const query = db
        .from(this.source())
        .select(this.detailColumns(db))
        .modify((qb) => this.applyDetailFilters(qb, tgl, filters, search))
        .modify((qb) =>
          this.applyDetailOrder(qb, sort?.sortBy, sort?.sortDirection),
        );
      if (limit > 0) query.offset((page - 1) * limit).limit(limit);

      const data: StatusJobDetailRow[] = await query;
      return {
        data,
        type: total > 500 ? 'json' : 'local',
        total,
        pagination: {
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : 1,
          totalItems: total,
          itemsPerPage: limit > 0 ? limit : total,
        },
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        'Gagal mengambil detail status job',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA STATUS JOB.',
      );
    }
  }

  /**
   * Simpan perubahan kelompok: baris yang dihapus dari form ikut terhapus,
   * baris berid diperbarui, baris tanpa id ditambahkan. Tanggal kelompok tidak
   * bisa diubah (memindah tanggal = hapus lalu tambah).
   */
  async update(
    tglstatus: string,
    dto: UpdateStatusjobDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { updatedItem: StatusJobGroupRow }> {
    try {
      const pathDate = formatDateToSQL(String(tglstatus ?? '').trim());
      if (!pathDate) {
        throw new BadRequestException('TANGGAL TIDAK VALID (DD-MM-YYYY).');
      }
      if (formatDateToSQL(dto.tglstatus) !== pathDate) {
        throw new BadRequestException([
          { path: ['tglstatus'], message: 'TANGGAL TIDAK DAPAT DIUBAH' },
        ]);
      }
      const group = this.toGroup({ ...dto, tglstatus: pathDate });
      const key = this.groupKey(group);
      const modifiedby = dto.modifiedby ?? '';

      const existing: {
        id: string;
        job: string | null;
        keterangan: string | null;
      }[] = await trx(this.tableName)
        .where({
          tglstatus: group.tglstatus,
          jenisorder_id: group.jenisorder_id,
          statusjob: group.statusjob,
        })
        .select('*');
      if (!existing.length) {
        throw new NotFoundException('DATA STATUS JOB TIDAK DITEMUKAN.');
      }

      await this.assertTidakDikunci(key, modifiedby, trx);
      const { statusNama } = await this.assertReferensiAda(group, trx);

      const existingById = new Map(
        existing.map((row) => [String(row.id), row]),
      );
      const submitted = dto.details.map((row) => ({
        id: row.id ? String(row.id) : null,
        job: String(row.job).trim(),
        keterangan: String(row.keterangan).trim().toUpperCase(),
      }));
      // Baris form yang id-nya bukan milik kelompok ini diperlakukan baru.
      const keptIds = new Set(
        submitted
          .map((row) => row.id)
          .filter((id): id is string => !!id && existingById.has(id)),
      );
      const ownIds = existing.map((row) => String(row.id));
      await this.assertJobValid(
        group,
        submitted.map((row) => row.job),
        ownIds,
        statusNama,
        trx,
      );

      const trail = (
        aksi: 'ADD' | 'EDIT' | 'DELETE',
        id: string,
        data: unknown,
      ) =>
        this.logTrailService.create(
          {
            namatabel: this.tableName,
            postingdari: `${aksi} STATUS JOB`,
            idtrans: id,
            nobuktitrans: id,
            aksi,
            datajson: JSON.stringify(data),
            modifiedby,
          },
          trx,
        );

      const now = this.utilsService.getTime();

      for (const row of existing) {
        if (keptIds.has(String(row.id))) continue;
        await trx(this.tableName).where('id', row.id).delete();
        await trail('DELETE', String(row.id), row);
      }

      for (const row of submitted) {
        const old = row.id ? existingById.get(row.id) : undefined;
        if (old && row.id) {
          if (old.job === row.job && old.keterangan === row.keterangan) {
            continue;
          }
          const changes = {
            job: row.job,
            keterangan: row.keterangan,
            modifiedby,
            updated_at: now,
          };
          await trx(this.tableName).where('id', row.id).update(changes);
          await trail('EDIT', row.id, { ...old, ...changes });
        } else {
          const record = {
            id: await uuidV7(trx),
            statusjob: group.statusjob,
            job: row.job,
            tglstatus: group.tglstatus,
            keterangan: row.keterangan,
            jenisorder_id: group.jenisorder_id,
            modifiedby,
            created_at: now,
            updated_at: now,
          };
          await trx(this.tableName).insert(record);
          await trail('ADD', record.id, record);
        }
      }

      // Kunci edit milik pengguna ini dilepas begitu tersimpan.
      await trx('locks')
        .where({ table: this.tableName, tableid: key, editing_by: modifiedby })
        .delete();

      const updatedItem = (await this.findGroupRow(
        key,
        trx,
      )) as StatusJobGroupRow;
      const grid = await this.buildGridWindow(key, dto, trx);
      return { updatedItem, ...grid };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MENGUBAH DATA STATUS JOB.',
        'simpan',
      );
    }
  }

  /** Hapus satu kelompok beserta seluruh jobnya. */
  async delete(
    tglstatus: string,
    dto: Pick<GroupStatusjobDto, 'jenisorder_id' | 'statusjob'>,
    trx: Knex.Transaction,
    modifiedby: string,
  ): Promise<{
    status: number;
    message: string;
    deletedData: StatusJobGroupRow;
  }> {
    try {
      const group = this.toGroup({ ...dto, tglstatus });
      const key = this.groupKey(group);

      // Hanya kelompok 'DATA STATUS JOB' (bukan TGL BOOKING milik sistem).
      const deletedData = await this.findGroupRow(key, trx);
      const rows: { id: string }[] = deletedData
        ? await trx(this.tableName)
            .where({
              tglstatus: group.tglstatus,
              jenisorder_id: group.jenisorder_id,
              statusjob: group.statusjob,
            })
            .select('*')
        : [];
      const inputGroup = await trx('parameter')
        .where({ id: group.statusjob, grp: GRP_INPUT })
        .first('id');
      if (!deletedData || !rows.length || !inputGroup) {
        throw new NotFoundException('DATA STATUS JOB TIDAK DITEMUKAN.');
      }
      await this.assertTidakDikunci(key, modifiedby, trx);

      await trx(this.tableName)
        .whereIn(
          'id',
          rows.map((row) => row.id),
        )
        .delete();
      await trx('locks')
        .where({ table: this.tableName, tableid: key })
        .delete();

      for (const row of rows) {
        await this.logTrailService.create(
          {
            namatabel: this.tableName,
            postingdari: 'DELETE STATUS JOB',
            idtrans: row.id,
            nobuktitrans: row.id,
            aksi: 'DELETE',
            datajson: JSON.stringify(row),
            modifiedby,
          },
          trx,
        );
      }
      return { status: 200, message: 'Data deleted successfully', deletedData };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MENGHAPUS DATA STATUS JOB.',
        'hapus',
      );
    }
  }

  // ─── Status milik sistem (approval orderan) ────────────────────────────────

  /**
   * Status TGL BOOKING yang ditulis sistem saat booking di-approve menjadi
   * orderan (dipanggil OrderanHeaderService.approval). Tidak ikut mengatur
   * grid: tidak ada findAll/posisi, dan tidak menyentuh Redis.
   */
  async addSystemStatus(
    input: {
      job: string;
      tglstatus: string;
      jenisorder_id: string;
      modifiedby: string;
    },
    trx: Knex.Transaction,
  ): Promise<{ status: number; id: string }> {
    const status = await trx('parameter')
      .where({ grp: GRP_SISTEM, text: TEXT_TGL_BOOKING })
      .first('id');
    if (!status) {
      throw new InternalServerErrorException(
        `PARAMETER ${GRP_SISTEM} ${TEXT_TGL_BOOKING} TIDAK DITEMUKAN. HUBUNGI ADMIN.`,
      );
    }
    const tglstatus = formatDateToSQL(input.tglstatus);
    if (!tglstatus) {
      throw new BadRequestException('TANGGAL STATUS JOB TIDAK VALID.');
    }

    const now = this.utilsService.getTime();
    const record = {
      id: await uuidV7(trx),
      statusjob: String(status.id),
      job: String(input.job),
      tglstatus,
      keterangan: null,
      jenisorder_id: input.jenisorder_id,
      modifiedby: input.modifiedby,
      created_at: now,
      updated_at: now,
    };
    await trx(this.tableName).insert(record);
    await this.logTrailService.create(
      {
        namatabel: this.tableName,
        postingdari: 'ADD STATUS JOB',
        idtrans: record.id,
        nobuktitrans: record.id,
        aksi: 'ADD',
        datajson: JSON.stringify(record),
        modifiedby: input.modifiedby,
      },
      trx,
    );
    // `status` dibandingkan pemanggil dengan hasil GlobalService.approval.
    return { status: HttpStatus.OK, id: record.id };
  }

  /**
   * Hapus status TGL BOOKING milik satu job (dipanggil
   * OrderanHeaderService.nonApproval). Tidak ada baris = tidak ada yang
   * dihapus (bukan error).
   */
  async removeSystemStatusByJob(
    input: { job: string; jenisorder_id?: string | null },
    modifiedby: string,
    trx: Knex.Transaction,
  ): Promise<{ status: number; deleted: number }> {
    const status = await trx('parameter')
      .where({ grp: GRP_SISTEM, text: TEXT_TGL_BOOKING })
      .first('id');
    if (!status) return { status: HttpStatus.OK, deleted: 0 };

    const rows: { id: string }[] = await trx(this.tableName)
      .where({ statusjob: status.id, job: String(input.job) })
      .modify((qb) => {
        if (input.jenisorder_id) qb.where('jenisorder_id', input.jenisorder_id);
      })
      .select('*');

    for (const row of rows) {
      await trx(this.tableName).where('id', row.id).delete();
      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE STATUS JOB',
          idtrans: row.id,
          nobuktitrans: row.id,
          aksi: 'DELETE',
          datajson: JSON.stringify(row),
          modifiedby,
        },
        trx,
      );
    }
    return { status: HttpStatus.OK, deleted: rows.length };
  }

  // ─── Report & export ───────────────────────────────────────────────────────

  /** Params detail satu kelompok: filter kolom/search/sort dari grid + kunci kelompok. */
  private groupQuery(
    group: StatusJobGroup,
    { search, filters, sort }: QueryParams,
  ): { tgl: string; params: QueryParams } {
    return {
      tgl: group.tglstatus,
      params: {
        search,
        filters: {
          ...(filters ?? {}),
          // Kunci kelompok mengalahkan apa pun yang dikirim di filters.
          jenisOrderan: group.jenisorder_id,
          jenisStatusJob: group.statusjob,
        },
        sort,
      },
    };
  }

  /**
   * Data StatusJob.mrt: satu baris per job; kolom header (tglstatus, jenis
   * order, jenis status) sudah ada di setiap baris view.
   */
  async loadReportData(
    dto: GroupStatusjobDto,
    {
      username,
      judullaporan,
      search,
      filters,
      sort,
    }: { username: string; judullaporan?: string } & QueryParams,
    db: Knex,
  ): Promise<Record<string, string | number | null>[]> {
    const group = this.toGroup(dto);
    const { tgl, params } = this.groupQuery(group, { search, filters, sort });
    const { data } = await this.findDetail(
      tgl,
      { ...params, pagination: { page: 1, limit: 0 } },
      db,
    );
    if (!data.length) {
      throw new NotFoundException('DATA STATUS JOB TIDAK DITEMUKAN.');
    }

    const now = new Date();
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return data.map((row) => ({
      ...row,
      judullaporan: judullaporan ?? 'LAPORAN STATUS JOB',
      usercetak: username,
      tglcetak,
      judul: 'PT. TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  /** Info kelompok untuk judul export; 404 bila kelompok tidak ada. */
  async loadExportGroup(
    dto: GroupStatusjobDto,
    db: Knex,
  ): Promise<StatusJobExportGroup> {
    const group = this.toGroup(dto);
    const row = await this.findGroupRow(this.groupKey(group), db);
    if (!row) throw new NotFoundException('DATA STATUS JOB TIDAK DITEMUKAN.');
    return {
      tglstatus: row.tglstatus,
      jenisorder_nama: row.jenisorder_nama,
      statusjob_nama: row.statusjob_nama,
    };
  }

  /**
   * Query export: job-job satu kelompok dengan filter kolom/search & sort yang
   * sama dengan grid detail, tanpa paging (jalur background `.stream()`).
   */
  buildExportQuery(
    dto: GroupStatusjobDto,
    { search, filters, sort }: QueryParams,
    db: Knex,
  ): Knex.QueryBuilder {
    const { tgl, params } = this.groupQuery(this.toGroup(dto), {
      search,
      filters,
      sort,
    });
    return db
      .from(this.source())
      .select(this.exportColumns(db))
      .modify((qb) =>
        this.applyDetailFilters(qb, tgl, params.filters, params.search),
      )
      .modify((qb) =>
        this.applyDetailOrder(
          qb,
          params.sort?.sortBy,
          params.sort?.sortDirection,
        ),
      );
  }

  async countExportRows(
    dto: GroupStatusjobDto,
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: Knex,
  ): Promise<number> {
    const { tgl, params } = this.groupQuery(this.toGroup(dto), {
      search,
      filters,
    });
    const result = await db
      .from(this.source())
      .count('u.id as total')
      .modify((qb) =>
        this.applyDetailFilters(qb, tgl, params.filters, params.search),
      )
      .first();
    return Number(result?.total ?? 0);
  }

  /** Sheet export per kelompok: blok master di atas, daftar job di bawah. */
  buildExportSheet(group: StatusJobExportGroup): ExportSheetDefinition {
    return {
      sheetName: 'Status Job',
      titleLines: [
        'PT. TRANSPORINDO AGUNG SEJAHTERA',
        'LAPORAN STATUS JOB',
        String(group.statusjob_nama ?? ''),
      ],
      infoLines: [
        {
          label: 'TGL STATUS',
          value: group.tglstatus,
          numFmt: EXCEL_FORMAT.TANGGAL,
        },
        { label: 'JENIS ORDERAN', value: group.jenisorder_nama },
        { label: 'JENIS STATUS', value: group.statusjob_nama },
      ],
      headers: [
        'NO.',
        'JOB',
        'TGL ORDER',
        'NO CONTAINER',
        'NO SEAL',
        'SHIPPER',
        'NO SP',
        'LOKASI STUFFING',
        'KETERANGAN',
      ],
      columnWidths: [6, 24, 14, 20, 20, 30, 20, 30, 40],
      columnFormats: [
        null,
        null,
        { numFmt: EXCEL_FORMAT.TANGGAL, align: 'center' },
        null,
        null,
        null,
        null,
        null,
        null,
      ],
      mapRow: (row: StatusJobExportRow, rowNumber: number) => [
        rowNumber,
        row.job_nama,
        row.tglorder,
        row.nocontainer,
        row.noseal,
        row.shipper_nama,
        row.nosp,
        row.lokasistuffing_nama,
        row.keterangan,
      ],
    };
  }
}

export interface StatusJobExportRow {
  job_nama: string | null;
  tglorder: string | null;
  nocontainer: string | null;
  noseal: string | null;
  shipper_nama: string | null;
  nosp: string | null;
  lokasistuffing_nama: string | null;
  keterangan: string | null;
}
