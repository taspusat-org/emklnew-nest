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
import {
  calculateItemIndex,
  formatDateToSQL,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';
import {
  CreateTarifbiayaemklDto,
  normalizeNominal,
} from './dto/create-tarifbiayaemkl.dto';
import { UpdateTarifbiayaemklDto } from './dto/update-tarifbiayaemkl.dto';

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
 * Satu baris grid. Tanggal berupa teks 'DD-MM-YYYY' dan angka berupa teks
 * numeric dari driver pg ('1250000.00').
 */
export interface TarifbiayaemklRow {
  id: string;
  biayaemkl_id: string;
  biayaemkl_text: string | null;
  pelayaran_id: string | null;
  pelayaran_text: string | null;
  container_id: string | null;
  container_text: string | null;
  tujuankapal_id: string | null;
  tujuankapal_text: string | null;
  tglberlaku: string;
  tglberakhir: string | null;
  nominal: string;
  nominalsebelumnya: string | null;
  selisih: string | null;
  persenkenaikan: string | null;
  keterangan: string | null;
  statusaktif: string | null;
  statusaktif_text: string | null;
  statusaktif_memo: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface TarifbiayaemklExportRow {
  biayaemkl_text: string | null;
  pelayaran_text: string | null;
  container_text: string | null;
  tujuankapal_text: string | null;
  tglberlaku: string | null;
  tglberakhir: string | null;
  nominal: string | null;
  nominalsebelumnya: string | null;
  selisih: string | null;
  persenkenaikan: string | null;
  keterangan: string | null;
  statusaktif_text: string | null;
}

export interface TarifbiayaemklListResult {
  data: TarifbiayaemklRow[];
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
  pagedData: Record<number, TarifbiayaemklRow[]>;
}

/** Kolom yang disimpan form (selain id/created_at/updated_at). */
interface TarifbiayaemklData {
  biayaemkl_id: string;
  pelayaran_id: string;
  container_id: string;
  tujuankapal_id: string;
  tglberlaku: string | null; // YYYY-MM-DD
  nominal: string | null; // '1250000.00', lihat normalizeNominal
  keterangan: string | null;
  statusaktif: string;
  modifiedby: string;
}

/**
 * Pelanggaran uq_tarifbiayaemkl menyangkut lima field sekaligus, jadi dikirim
 * sebagai pesan biasa (alert di frontend), bukan error satu field.
 */
const KOMBINASI_SUDAH_ADA =
  'TARIF DENGAN BIAYA EMKL, PELAYARAN, CONTAINER, TUJUAN KAPAL DAN TGL BERLAKU YANG SAMA SUDAH ADA';

/** FK tabel tarifbiayaemkl -> field form yang nilainya tidak ditemukan. */
const FK_FIELD: Readonly<Record<string, { path: string; message: string }>> = {
  fk_tarifbiayaemkl_biayaemkl: {
    path: 'biayaemkl_id',
    message: 'BIAYA EMKL YANG DIPILIH TIDAK DITEMUKAN',
  },
  fk_tarifbiayaemkl_pelayaran: {
    path: 'pelayaran_id',
    message: 'PELAYARAN YANG DIPILIH TIDAK DITEMUKAN',
  },
  fk_tarifbiayaemkl_container: {
    path: 'container_id',
    message: 'CONTAINER YANG DIPILIH TIDAK DITEMUKAN',
  },
  fk_tarifbiayaemkl_tujuankapal: {
    path: 'tujuankapal_id',
    message: 'TUJUAN KAPAL YANG DIPILIH TIDAK DITEMUKAN',
  },
  fk_tarifbiayaemkl_statusaktif: {
    path: 'statusaktif',
    message: 'STATUS AKTIF YANG DIPILIH TIDAK VALID',
  },
};

const DEFAULT_SORT = 'biayaemkl_text';

/**
 * '1250000.5' -> '1,250,000.50' (format grid). Diolah sebagai teks supaya nilai
 * numeric(18,2) di atas presisi double tetap utuh.
 */
export function formatNominalText(value: string | null): string | null {
  if (value === null || value === undefined) return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value).trim());
  if (!match) return String(value);
  const [, sign, intPart, decPart = ''] = match;
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}.${decPart.padEnd(2, '0').slice(0, 2)}`;
}

@Injectable()
export class TarifbiayaemklService {
  private readonly logger = new Logger(TarifbiayaemklService.name);
  private readonly tableName = 'tarifbiayaemkl';
  private readonly viewName = 'vtarifbiayaemkl';

  /** Kolom teks: filter & search ilike langsung. */
  private readonly TEXT_COLUMNS: readonly string[] = [
    'biayaemkl_text',
    'pelayaran_text',
    'container_text',
    'tujuankapal_text',
    'keterangan',
    'modifiedby',
  ];
  /** Kolom date: dicari dalam format tampilan grid 'DD-MM-YYYY'. */
  private readonly DATE_COLUMNS: readonly string[] = [
    'tglberlaku',
    'tglberakhir',
  ];
  private readonly DATETIME_COLUMNS: readonly string[] = [
    'created_at',
    'updated_at',
  ];
  /** Kolom numeric: dicari sebagai teks angka tanpa pemisah ribuan. */
  private readonly NUMERIC_COLUMNS: readonly string[] = [
    'nominal',
    'nominalsebelumnya',
    'selisih',
    'persenkenaikan',
  ];
  /** Kolom status: filter = id persis, search & sort = teks parameternya. */
  private readonly STATUS_TEXT: Readonly<Record<string, string>> = {
    statusaktif: 'statusaktif_text',
  };
  /** Key filter yang diterima dari grid. Key lain diabaikan (bukan 500). */
  private readonly FILTER_COLUMNS: readonly string[] = [
    ...this.TEXT_COLUMNS,
    ...this.DATE_COLUMNS,
    ...this.DATETIME_COLUMNS,
    ...this.NUMERIC_COLUMNS,
    'statusaktif',
  ];
  /**
   * sortBy berupa id diurutkan menurut teksnya (urutan id tidak bermakna bagi
   * pengguna); sort default "biayaemkl_id asc" = urut nama biaya EMKL.
   */
  private readonly SORT_ALIAS: Readonly<Record<string, string>> = {
    biayaemkl_id: 'biayaemkl_text',
    pelayaran_id: 'pelayaran_text',
    container_id: 'container_text',
    tujuankapal_id: 'tujuankapal_text',
    statusaktif: 'statusaktif_text',
  };
  private readonly SORTABLE: ReadonlySet<string> = new Set([
    ...this.TEXT_COLUMNS,
    ...this.DATE_COLUMNS,
    ...this.DATETIME_COLUMNS,
    ...this.NUMERIC_COLUMNS,
    'statusaktif_text',
  ]);
  /**
   * Kolom tabel lain yang menyimpan id tarif ini. Per 2026-12 tidak ada:
   * `tarifbiayaemkldetail.tarifbiayaemkl_id` menunjuk ke `tarifbiayaemklheader`,
   * bukan ke tabel ini. findFirstReference tetap dipanggil supaya FK yang
   * ditambahkan kelak ikut tercek.
   */
  private readonly REFERENCED_BY: readonly { table: string; column: string }[] =
    [];
  /** Kolom yang dibaca file export dan LaporanTarifBiayaEmkl.mrt. */
  private exportColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.biayaemkl_text',
      'u.pelayaran_text',
      'u.container_text',
      'u.tujuankapal_text',
      db.raw("to_char(u.tglberlaku, 'DD-MM-YYYY') as tglberlaku"),
      db.raw("to_char(u.tglberakhir, 'DD-MM-YYYY') as tglberakhir"),
      'u.nominal',
      'u.nominalsebelumnya',
      'u.selisih',
      'u.persenkenaikan',
      'u.keterangan',
      'u.statusaktif_text',
    ];
  }

  constructor(
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}

  /**
   * Sumber data grid: view `vtarifbiayaemkl` (tarifbiayaemkl + nama master +
   * status aktif + riwayat tarif, dibuat migration
   * `20261204000002_create_vtarifbiayaemkl.ts`), dialiaskan `u` supaya filter,
   * sort, dan row_number memakai nama kolom yang sama dengan key grid.
   */
  private source(): string {
    return `${this.viewName} as u`;
  }

  /** Kolom satu baris grid; dipakai findAll dan pengambilan satu baris. */
  private rowColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.id',
      'u.biayaemkl_id',
      'u.biayaemkl_text',
      'u.pelayaran_id',
      'u.pelayaran_text',
      'u.container_id',
      'u.container_text',
      'u.tujuankapal_id',
      'u.tujuankapal_text',
      // date dari driver pg menjadi Date tengah malam waktu lokal dan bergeser
      // sehari saat di-JSON-kan; kirim sebagai teks tampilan.
      db.raw("to_char(u.tglberlaku, 'DD-MM-YYYY') as tglberlaku"),
      db.raw("to_char(u.tglberakhir, 'DD-MM-YYYY') as tglberakhir"),
      'u.nominal',
      'u.nominalsebelumnya',
      'u.selisih',
      'u.persenkenaikan',
      'u.keterangan',
      'u.statusaktif',
      'u.statusaktif_text',
      'u.statusaktif_memo',
      'u.modifiedby',
      db.raw("to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
    ];
  }

  private findRow(
    id: string,
    db: Knex,
  ): Promise<TarifbiayaemklRow | undefined> {
    return db
      .from(this.source())
      .select(this.rowColumns(db))
      .where('u.id', id)
      .first();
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
      // Grid menampilkan "1,250,000.00"; buang pemisah ribuan sebelum dicocokkan.
      const digits = value.replace(/,/g, '');
      if (!digits) return;
      qb[where]('u.??::text ilike ?', [key, `%${escapeLike(digits)}%`]);
    } else {
      qb[where]('u.?? ilike ?', [
        this.STATUS_TEXT[key] ?? key,
        `%${escapeLike(value)}%`,
      ]);
    }
  }

  private applyFilters(
    qb: Knex.QueryBuilder,
    filters: Filters = {},
    search?: string,
  ): void {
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
      if (this.STATUS_TEXT[key]) {
        qb.andWhere(`u.${key}`, String(raw)); // FilterOptions mengirim id parameter
      } else {
        this.matchColumn(qb, key, String(raw).trim(), 'and');
      }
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

  /** Nilai yang disimpan; DTO sudah memvalidasi, pipe tidak mentransformasi. */
  private toData(dto: CreateTarifbiayaemklDto): TarifbiayaemklData {
    const keterangan = String(dto.keterangan ?? '')
      .trim()
      .toUpperCase();
    return {
      // id disimpan apa adanya (tanpa uppercase).
      biayaemkl_id: String(dto.biayaemkl_id).trim(),
      pelayaran_id: String(dto.pelayaran_id).trim(),
      container_id: String(dto.container_id).trim(),
      tujuankapal_id: String(dto.tujuankapal_id).trim(),
      tglberlaku: formatDateToSQL(dto.tglberlaku),
      nominal: normalizeNominal(dto.nominal),
      keterangan: keterangan || null,
      statusaktif: String(dto.statusaktif).trim(),
      modifiedby: dto.modifiedby ?? '',
    };
  }

  /**
   * Penjaga utama kombinasi kembar (uq_tarifbiayaemkl menjadi jaring terakhir
   * untuk race antar request). Keempat id wajib, jadi `=` cukup.
   */
  private async assertKombinasiUnik(
    data: TarifbiayaemklData,
    db: Knex,
    excludeId?: string,
  ): Promise<void> {
    const query = db(this.tableName).where({
      biayaemkl_id: data.biayaemkl_id,
      pelayaran_id: data.pelayaran_id,
      container_id: data.container_id,
      tujuankapal_id: data.tujuankapal_id,
      tglberlaku: data.tglberlaku,
    });
    if (excludeId) query.whereNot('id', excludeId);
    if (await query.first('id')) {
      throw new BadRequestException(KOMBINASI_SUDAH_ADA);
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
    if (code === '23505') {
      // id berasal dari uuidV7, jadi pelanggaran unik praktis hanya di
      // uq_tarifbiayaemkl.
      return new BadRequestException(KOMBINASI_SUDAH_ADA);
    }
    if (code === '23514') {
      // ck_tarifbiayaemkl_nominal
      return new BadRequestException([
        { path: ['nominal'], message: 'NOMINAL TIDAK BOLEH NEGATIF' },
      ]);
    }
    if (code === '23503') {
      if (aksi === 'hapus') {
        return new ConflictException(
          'DATA TIDAK DAPAT DIHAPUS KARENA MASIH DIGUNAKAN PADA DATA LAIN.',
        );
      }
      const field = FK_FIELD[constraint ?? ''];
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
        sort: { sortBy: ctx.sortBy ?? DEFAULT_SORT, sortDirection: dir },
        isLookUp: false,
        useCustomOffset: true,
      },
      db,
    );
    const rows = result.data;
    const pagedData: Record<number, TarifbiayaemklRow[]> = {};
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
    dto: CreateTarifbiayaemklDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { newItem: TarifbiayaemklRow }> {
    try {
      const data = this.toData(dto);
      await this.assertKombinasiUnik(data, trx);

      const id = await uuidV7(trx);
      const now = this.utilsService.getTime();
      await trx(this.tableName).insert({
        id,
        ...data,
        created_at: now,
        updated_at: now,
      });
      const newItem = (await this.findRow(id, trx)) as TarifbiayaemklRow;
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD TARIF BIAYA EMKL',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );
      return { newItem, ...grid };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MENYIMPAN DATA TARIF BIAYA EMKL.',
        'simpan',
      );
    }
  }

  async findAll(
    params: FindAllParams,
    db: Knex,
  ): Promise<TarifbiayaemklListResult> {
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

      // LookUp mode local (total <= 500): hasilnya disimpan di Redux dan LookUp
      // tidak memanggil endpoint lagi, jadi semua baris harus terkirim walau
      // pemanggil mengirim limit.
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

      const data: TarifbiayaemklRow[] = await query;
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
        'Gagal mengambil data tarif biaya emkl',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA TARIF BIAYA EMKL.',
      );
    }
  }

  async update(
    id: string,
    dto: UpdateTarifbiayaemklDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { updatedItem: TarifbiayaemklRow }> {
    try {
      // tglberlaku sebagai teks 'YYYY-MM-DD' supaya hasChanges membandingkan
      // nilai yang sebanding dengan hasil formatDateToSQL.
      const existing: Record<string, unknown> | undefined = await trx(
        this.tableName,
      )
        .select(
          'biayaemkl_id',
          'pelayaran_id',
          'container_id',
          'tujuankapal_id',
          trx.raw("to_char(tglberlaku, 'YYYY-MM-DD') as tglberlaku"),
          'nominal',
          'keterangan',
          'statusaktif',
          'modifiedby',
        )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException('DATA TARIF BIAYA EMKL TIDAK DITEMUKAN.');
      }

      const changes = this.toData(dto);
      await this.assertKombinasiUnik(changes, trx, id);

      // Hanya kolom form; info, created_at tidak tersentuh.
      if (this.utilsService.hasChanges(changes, existing)) {
        await trx(this.tableName)
          .where('id', id)
          .update({ ...changes, updated_at: this.utilsService.getTime() });
      }

      const updatedItem = (await this.findRow(id, trx)) as TarifbiayaemklRow;
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT TARIF BIAYA EMKL',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: dto.modifiedby,
        },
        trx,
      );
      return { updatedItem, ...grid };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MENGUBAH DATA TARIF BIAYA EMKL.',
        'simpan',
      );
    }
  }

  async delete(
    id: string,
    trx: Knex.Transaction,
    modifiedby: string,
  ): Promise<{
    status: number;
    message: string;
    deletedData: TarifbiayaemklRow;
  }> {
    try {
      const existing = await this.findRow(id, trx);
      if (!existing) {
        throw new NotFoundException('DATA TARIF BIAYA EMKL TIDAK DITEMUKAN.');
      }

      await this.assertTidakDipakai(id, trx);
      await trx(this.tableName).where('id', id).delete();

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE TARIF BIAYA EMKL',
          idtrans: id,
          nobuktitrans: id,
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
      throw this.toHttpError(
        error,
        'GAGAL MENGHAPUS DATA TARIF BIAYA EMKL.',
        'hapus',
      );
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
      .from(this.source())
      .select(this.exportColumns(db))
      .modify((qb) => this.applyFilters(qb, filters ?? {}, search))
      .modify((qb) => this.applyOrder(qb, sort?.sortBy, sort?.sortDirection));
  }

  /** Dihitung dari view: search mencari ke kolom *_text yang hanya ada di view. */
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

  /** Data LaporanTarifBiayaEmkl.mrt: baris yang lolos filter & sort grid. */
  async loadReportData(
    params: QueryParams,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: Knex,
  ): Promise<Record<string, string | number | null>[]> {
    const rows: TarifbiayaemklExportRow[] = await this.buildExportQuery(
      params,
      db,
    );

    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return rows.map((row) => ({
      ...row,
      // Kolom template bertipe teks: tampilkan seperti grid ("1,250,000.00").
      nominal: formatNominalText(row.nominal),
      judullaporan: judullaporan ?? 'LAPORAN TARIF BIAYA EMKL',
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
      'LAPORAN TARIF BIAYA EMKL',
      'Data Export',
    ],
    headers: [
      'NO.',
      'BIAYA EMKL',
      'PELAYARAN',
      'CONTAINER',
      'TUJUAN KAPAL',
      'TGL BERLAKU',
      'TGL BERAKHIR',
      'NOMINAL',
      'NOMINAL SEBELUMNYA',
      'SELISIH',
      'KENAIKAN (%)',
      'KETERANGAN',
      'STATUS AKTIF',
    ],
    columnWidths: [6, 30, 30, 20, 25, 14, 14, 18, 20, 18, 14, 40, 16],
    columnFormats: [
      null,
      null,
      null,
      null,
      null,
      { numFmt: EXCEL_FORMAT.TANGGAL, align: 'center' },
      { numFmt: EXCEL_FORMAT.TANGGAL, align: 'center' },
      { numFmt: EXCEL_FORMAT.ANGKA_DESIMAL },
      { numFmt: EXCEL_FORMAT.ANGKA_DESIMAL },
      { numFmt: EXCEL_FORMAT.ANGKA_DESIMAL },
      // persenkenaikan sudah dalam persen (12.5 = 12,5%), bukan pecahan.
      { numFmt: EXCEL_FORMAT.ANGKA_DESIMAL },
      null,
      null,
    ],
    mapRow: (row: TarifbiayaemklExportRow, rowNumber: number) => [
      rowNumber,
      row.biayaemkl_text,
      row.pelayaran_text,
      row.container_text,
      row.tujuankapal_text,
      row.tglberlaku,
      row.tglberakhir,
      row.nominal,
      row.nominalsebelumnya,
      row.selisih,
      row.persenkenaikan,
      row.keterangan,
      row.statusaktif_text,
    ],
  };
}
