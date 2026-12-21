import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Knex } from 'knex';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { escapeLike, UtilsService, withUuidV7 } from 'src/utils/utils.service';
import { normalizeAngka } from 'src/modules/panjarheader/dto/create-panjarheader.dto';

type Filters = Record<string, string | number | null | undefined>;

/**
 * Satu baris detail yang dikirim PanjarheaderService. `nobukti` & `modifiedby`
 * diisi header; field lain berasal dari form (sudah lolos DTO).
 */
export interface PanjarDetailPayload {
  id?: string | number | null;
  nobukti: string;
  orderanmuatan_nobukti: string;
  estimasi: string | number;
  nominal: string | number;
  keterangan?: string | null;
  modifiedby: string;
}

/** Satu baris grid detail. Angka berupa teks numeric dari driver pg. */
export interface PanjarDetailRow {
  id: string;
  panjar_id: string;
  nobukti: string;
  orderanmuatan_nobukti: string;
  estimasi: string | null;
  nominal: string | null;
  keterangan: string | null;
  info: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface PanjarDetailListResult {
  data: PanjarDetailRow[];
  type: 'json' | 'local';
  total: number;
  pagination: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
  };
}

export interface PanjarDetailSyncResult {
  inserted: number;
  updated: number;
  deleted: number;
}

/** Kolom detail yang disimpan (selain id/panjar_id/created_at/updated_at). */
interface DetailData {
  nobukti: string;
  orderanmuatan_nobukti: string;
  estimasi: string;
  nominal: string;
  keterangan: string | null;
  modifiedby: string;
}

const DEFAULT_SORT = 'created_at';

@Injectable()
export class PanjarmuatandetailService {
  private readonly logger = new Logger(PanjarmuatandetailService.name);
  private readonly tableName = 'panjarmuatandetail';
  private readonly viewName = 'vpanjarmuatandetail';

  private readonly TEXT_COLUMNS: readonly string[] = [
    'nobukti',
    'orderanmuatan_nobukti',
    'keterangan',
    'modifiedby',
  ];
  private readonly NUMERIC_COLUMNS: readonly string[] = ['estimasi', 'nominal'];
  private readonly DATETIME_COLUMNS: readonly string[] = [
    'created_at',
    'updated_at',
  ];
  /** Key filter yang diterima dari grid. Key lain diabaikan (bukan 500). */
  private readonly FILTER_COLUMNS: readonly string[] = [
    ...this.TEXT_COLUMNS,
    ...this.NUMERIC_COLUMNS,
    ...this.DATETIME_COLUMNS,
  ];
  private readonly SORTABLE: ReadonlySet<string> = new Set(this.FILTER_COLUMNS);

  constructor(
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}

  /**
   * Sumber data grid detail: view `vpanjarmuatandetail` (migration
   * `20261205000003_create_vpanjar.ts`), dialiaskan `u`. Tulis tetap ke tabel.
   */
  private source(): string {
    return `${this.viewName} as u`;
  }

  private rowColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.id',
      'u.panjar_id',
      'u.nobukti',
      'u.orderanmuatan_nobukti',
      'u.estimasi',
      'u.nominal',
      'u.keterangan',
      'u.info',
      'u.modifiedby',
      db.raw("to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
    ];
  }

  private matchColumn(
    qb: Knex.QueryBuilder,
    key: string,
    value: string,
    mode: 'and' | 'or',
  ): void {
    const where = mode === 'and' ? 'andWhereRaw' : 'orWhereRaw';
    if (this.DATETIME_COLUMNS.includes(key)) {
      qb[where]("to_char(u.??, 'DD-MM-YYYY HH24:MI:SS') ilike ?", [
        key,
        `%${escapeLike(value)}%`,
      ]);
    } else if (this.NUMERIC_COLUMNS.includes(key)) {
      // Grid menampilkan "1,250,000.00"; buang pemisah ribuan. Kolom numeric
      // wajib di-cast ke text (ilike numeric = "operator does not exist").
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
    const keys = Object.keys(filters ?? {}).filter((k) =>
      this.FILTER_COLUMNS.includes(k),
    );
    const term = String(search ?? '').trim();

    if (term && keys.length > 0) {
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

  /**
   * Urutan default = urutan input (created_at). Satu bukti di-insert dalam satu
   * batch sehingga created_at-nya kembar; id (uuid v7, naik berurutan) menjadi
   * pengurut kedua supaya OFFSET stabil.
   */
  private applyOrder(
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ): void {
    const dir = String(sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
    const col = this.SORTABLE.has(sortBy ?? '')
      ? (sortBy as string)
      : DEFAULT_SORT;
    qb.orderBy(`u.${col}`, dir).orderBy('u.id', dir);
  }

  private emptyResult(page: number, limit: number): PanjarDetailListResult {
    return {
      data: [],
      type: 'local',
      total: 0,
      pagination: {
        currentPage: page,
        totalPages: 0,
        totalItems: 0,
        itemsPerPage: limit,
      },
    };
  }

  /**
   * Detail satu panjar untuk grid detail & form edit. Bentuk balikan selalu
   * lengkap (termasuk `pagination`) walau kosong atau header belum dipilih,
   * supaya grid berjendela tahu kapan berhenti memuat.
   */
  async findAll(
    panjarId: string | undefined,
    params: FindAllParams,
    db: Knex,
  ): Promise<PanjarDetailListResult> {
    const { search, filters, pagination, sort, useCustomOffset } = params;
    const page = Number(pagination?.page) || 1;
    const limit = Number(pagination?.limit) || 0; // 0 = semua baris

    const headerId = String(panjarId ?? '').trim();
    if (!headerId) return this.emptyResult(page, limit);

    try {
      const countRow = await db
        .from(this.source())
        .count('u.id as total')
        .where('u.panjar_id', headerId)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      const total = Number(countRow?.total ?? 0);

      const query = db
        .from(this.source())
        .select(this.rowColumns(db))
        .where('u.panjar_id', headerId)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .modify((qb) => this.applyOrder(qb, sort?.sortBy, sort?.sortDirection));

      if (limit > 0) {
        const offset =
          useCustomOffset && pagination?.customOffset !== undefined
            ? pagination.customOffset
            : (page - 1) * limit;
        query.offset(offset).limit(limit);
      }

      const data: PanjarDetailRow[] = await query;
      return {
        data,
        type: total > 500 ? 'json' : 'local',
        total,
        pagination: {
          currentPage: page,
          totalPages: limit > 0 ? Math.ceil(total / limit) : total > 0 ? 1 : 0,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error(
        'Gagal mengambil data panjar muatan detail',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA PANJAR MUATAN DETAIL.',
      );
    }
  }

  /** Nilai yang disimpan; DTO sudah memvalidasi, pipe tidak mentransformasi. */
  private toData(row: PanjarDetailPayload, index: number): DetailData {
    const estimasi = normalizeAngka(row.estimasi);
    const nominal = normalizeAngka(row.nominal);
    const issues: { path: (string | number)[]; message: string }[] = [];
    if (estimasi === null) {
      issues.push({
        path: ['details', index, 'estimasi'],
        message: 'ESTIMASI HARUS ANGKA',
      });
    }
    if (nominal === null) {
      issues.push({
        path: ['details', index, 'nominal'],
        message: 'NOMINAL HARUS ANGKA',
      });
    }
    if (issues.length) throw new BadRequestException(issues);

    const keterangan = String(row.keterangan ?? '')
      .trim()
      .toUpperCase();
    return {
      nobukti: row.nobukti,
      // Nomor orderan adalah kunci (case-sensitive): disimpan apa adanya.
      orderanmuatan_nobukti: String(row.orderanmuatan_nobukti).trim(),
      estimasi: estimasi as string,
      nominal: nominal as string,
      keterangan: keterangan || null,
      modifiedby: row.modifiedby,
    };
  }

  /**
   * Bandingkan isi form dengan baris tersimpan. Angka dibandingkan setelah
   * dinormalisasi: driver pg mengembalikan numeric apa adanya ('222222',
   * '2.0'), sedangkan form menghasilkan '222222.00' — `hasChanges` (!=) akan
   * menganggapnya berubah.
   */
  private isChanged(
    data: DetailData,
    existing: Record<string, unknown>,
  ): boolean {
    return (Object.keys(data) as (keyof DetailData)[]).some((key) => {
      // Pengguna lain yang menyimpan tanpa mengubah baris ini bukan perubahan.
      if (key === 'modifiedby') return false;
      if (key === 'estimasi' || key === 'nominal') {
        return normalizeAngka(existing[key]) !== data[key];
      }
      return (existing[key] ?? null) !== (data[key] ?? null);
    });
  }

  /** Nomor orderan yang tidak ada di `orderanmuatan` -> error di baris itu. */
  private async assertOrderanAda(
    rows: DetailData[],
    trx: Knex.Transaction,
  ): Promise<void> {
    const nomor = [...new Set(rows.map((r) => r.orderanmuatan_nobukti))];
    if (!nomor.length) return;
    const found: string[] = await trx('orderanmuatan')
      .whereIn('nobukti', nomor)
      .pluck('nobukti');
    const ada = new Set(found);
    const issues = rows
      .map((r, index) => ({ r, index }))
      .filter(({ r }) => !ada.has(r.orderanmuatan_nobukti))
      .map(({ r, index }) => ({
        path: ['details', index, 'orderanmuatan_nobukti'],
        message: `ORDERAN MUATAN ${r.orderanmuatan_nobukti} TIDAK DITEMUKAN`,
      }));
    if (issues.length) throw new BadRequestException(issues);
  }

  /**
   * Sinkronkan detail satu panjar dengan isi form, di dalam transaksi header:
   * - baris ber-id milik header ini -> di-update bila berubah;
   * - baris milik header ini yang tidak dikirim lagi -> dihapus;
   * - baris tanpa id (atau id yang bukan milik header ini) -> di-insert dengan
   *   id baru (withUuidV7). id dari body tidak pernah dipakai untuk menulis ke
   *   baris header lain.
   * Semua perubahan tercatat di logtrail (satu entri, aksi per baris).
   */
  async create(
    details: PanjarDetailPayload[],
    headerId: string,
    trx: Knex.Transaction,
  ): Promise<PanjarDetailSyncResult> {
    try {
      const incoming = (details ?? []).map((row, index) => ({
        id: row.id === null || row.id === undefined ? '' : String(row.id),
        data: this.toData(row, index),
      }));
      await this.assertOrderanAda(
        incoming.map((r) => r.data),
        trx,
      );

      const existingRows: Record<string, unknown>[] = await trx(this.tableName)
        .where('panjar_id', headerId)
        .select('*');
      const existingById = new Map(
        existingRows.map((row) => [String(row.id), row]),
      );

      const now = this.utilsService.getTime();
      const keptIds = new Set<string>();
      const toUpdate: { id: string; data: DetailData; changed: boolean }[] = [];
      const toInsert: Record<string, unknown>[] = [];

      for (const row of incoming) {
        const existing = row.id ? existingById.get(row.id) : undefined;
        if (existing && !keptIds.has(row.id)) {
          keptIds.add(row.id);
          toUpdate.push({
            id: row.id,
            data: row.data,
            changed: this.isChanged(row.data, existing),
          });
        } else {
          toInsert.push({
            ...row.data,
            panjar_id: headerId,
            created_at: now,
            updated_at: now,
          });
        }
      }

      const toDelete = existingRows.filter(
        (row) => !keptIds.has(String(row.id)),
      );

      if (toDelete.length) {
        await trx(this.tableName)
          .where('panjar_id', headerId)
          .whereIn(
            'id',
            toDelete.map((row) => String(row.id)),
          )
          .delete();
      }

      const changed = toUpdate.filter((row) => row.changed);
      for (const row of changed) {
        await trx(this.tableName)
          .where({ id: row.id, panjar_id: headerId })
          .update({ ...row.data, updated_at: now });
      }

      let inserted: Record<string, unknown>[] = [];
      if (toInsert.length) {
        inserted = await trx(this.tableName)
          .insert(await withUuidV7(trx, toInsert))
          .returning('*');
      }

      if (toDelete.length || changed.length || inserted.length) {
        const log = [
          ...inserted.map((row) => ({ ...row, aksi: 'CREATE' })),
          ...toUpdate.map((row) => ({
            id: row.id,
            panjar_id: headerId,
            ...row.data,
            aksi: row.changed ? 'UPDATE' : 'NO UPDATE',
          })),
          ...toDelete.map((row) => ({ ...row, aksi: 'DELETE' })),
        ];
        const first = incoming[0]?.data ?? toDelete[0];
        await this.logTrailService.create(
          {
            namatabel: this.tableName,
            postingdari: 'EDIT PANJAR MUATAN DETAIL',
            idtrans: headerId,
            nobuktitrans: String(first?.nobukti ?? headerId),
            aksi: 'EDIT',
            datajson: JSON.stringify(log),
            modifiedby: String(first?.modifiedby ?? ''),
          },
          trx,
        );
      }

      return {
        inserted: inserted.length,
        updated: changed.length,
        deleted: toDelete.length,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        'Gagal menyimpan panjar muatan detail',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA PANJAR MUATAN DETAIL.',
      );
    }
  }

  /** Hapus seluruh detail satu panjar (dipakai saat header dihapus). */
  async deleteByHeader(
    headerId: string,
    nobukti: string,
    modifiedby: string,
    trx: Knex.Transaction,
  ): Promise<number> {
    const rows: Record<string, unknown>[] = await trx(this.tableName)
      .where('panjar_id', headerId)
      .select('*');
    if (!rows.length) return 0;

    await trx(this.tableName).where('panjar_id', headerId).delete();
    await this.logTrailService.create(
      {
        namatabel: this.tableName,
        postingdari: 'DELETE PANJAR MUATAN DETAIL',
        idtrans: headerId,
        nobuktitrans: nobukti,
        aksi: 'DELETE',
        datajson: JSON.stringify(rows),
        modifiedby,
      },
      trx,
    );
    return rows.length;
  }
}
