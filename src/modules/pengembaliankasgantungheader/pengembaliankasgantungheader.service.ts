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
import { PenerimaanheaderService } from 'src/modules/penerimaanheader/penerimaanheader.service';
import {
  PengembalianKasGantungDetailPayload,
  PengembalianKasGantungDetailRow,
  PengembaliankasgantungdetailService,
} from 'src/modules/pengembaliankasgantungdetail/pengembaliankasgantungdetail.service';
import { RunningNumberService } from 'src/modules/running-number/running-number.service';
import { numberToTerbilang } from 'src/utils/terbilang';
import {
  calculateItemIndex,
  formatDateToSQL,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';
import {
  CreatePengembaliankasgantungheaderDto,
  kasgantungNobuktiOf,
  normalizeNominal,
} from './dto/create-pengembaliankasgantungheader.dto';
import { UpdatePengembaliankasgantungheaderDto } from './dto/update-pengembaliankasgantungheader.dto';

type Filters = Record<string, string | number | null | undefined>;

/** Konteks grid yang ikut terkirim di body create/update ({...values, ...filters}). */
interface GridContext {
  search?: string;
  filters?: Filters;
  sortBy?: string;
  sortDirection?: string;
  limit?: number;
}

/** Satu baris grid header. Tanggal berupa teks. */
export interface PengembalianKasGantungHeaderRow {
  id: string;
  nobukti: string;
  tglbukti: string | null;
  keterangan: string | null;
  bank_id: string | null;
  penerimaan_nobukti: string | null;
  coakasmasuk: string | null;
  relasi_id: string | null;
  alatbayar_id: string | null;
  statusformat: string | null;
  info: string | null;
  modifiedby: string | null;
  created_at: string | null;
  updated_at: string | null;
  relasi_text: string | null;
  bank_text: string | null;
  coakasmasuk_text: string | null;
  alatbayar_text: string | null;
  link: string | null;
}

export interface PengembalianKasGantungHeaderListResult {
  data: PengembalianKasGantungHeaderRow[];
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
  pagedData: Record<number, PengembalianKasGantungHeaderRow[]>;
}

/** Kolom header yang diedit form. Kas/bank & COA kas masuk hanya saat create. */
interface HeaderData {
  tglbukti: string | null; // YYYY-MM-DD
  keterangan: string | null;
  relasi_id: string | null;
  alatbayar_id: string | null;
  modifiedby: string;
}

/** Satu kas gantung yang dikembalikan, sudah dinormalisasi. */
interface DetailInput {
  kasgantung_nobukti: string;
  keterangan: string | null;
  nominal: string; // '100000.00'
}

/** Format penomoran + coa lawan, diturunkan dari bank. */
interface FormatPenerimaanGantung {
  grp: string;
  subgrp: string;
  statusformat: string;
  bankCoa: string | null;
  postingdari: string | null;
  coaKasGantung: string | null;
}

export interface CheckValidasiResult {
  status: 'success' | 'failed';
  message: string;
}

export interface PengembalianKasGantungExportHeader {
  nobukti: string;
  tglbukti: string | null;
  keterangan: string | null;
  penerimaan_nobukti: string | null;
  relasi_text: string | null;
  bank_text: string | null;
  coakasmasuk_text: string | null;
}

/** Satu baris rincian export per bukti (buildExportBuktiQuery). */
interface PengembalianKasGantungExportDetailRow {
  nobukti: string;
  kasgantung_nobukti: string;
  kasgantung_tglbukti: string | null;
  keterangan: string | null;
  nominal: string | null;
}

type Issue = { path: (string | number)[]; message: string };

/** Lama kunci edit, sama dengan LocksService.forceEdit (5 menit). */
const LOCK_MINUTES = 5;

const DEFAULT_SORT = 'nobukti';

const MEMO_JSON = '(CASE WHEN memo IS JSON THEN memo::jsonb END)';

/** Teks numeric pg ('1500', '-2.5', '100000.00') -> sen, tanpa float. */
export const toCents = (value: unknown): bigint => {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(String(value ?? '0').trim());
  if (!match) return 0n;
  const frac = (match[3] ?? '').padEnd(2, '0').slice(0, 2);
  const cents = BigInt(match[2]) * 100n + BigInt(frac);
  return match[1] ? -cents : cents;
};

/** Sen -> '1,250,000.00' untuk pesan error. */
export const formatCents = (cents: bigint): string => {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const int = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${int}.${frac}`;
};

@Injectable()
export class PengembaliankasgantungheaderService {
  private readonly logger = new Logger(
    PengembaliankasgantungheaderService.name,
  );
  private readonly tableName = 'pengembaliankasgantungheader';
  private readonly viewName = 'vpengembaliankasgantungheader';

  private readonly TEXT_COLUMNS: readonly string[] = [
    'nobukti',
    'keterangan',
    'relasi_text',
    'bank_text',
    'coakasmasuk_text',
    'alatbayar_text',
    'penerimaan_nobukti',
    'modifiedby',
  ];
  /** Kolom tanggal, tampil 'DD-MM-YYYY'. */
  private readonly DATE_COLUMNS: readonly string[] = ['tglbukti'];
  private readonly DATETIME_COLUMNS: readonly string[] = [
    'created_at',
    'updated_at',
  ];
  /** Key filter kolom yang diterima dari grid. Key lain diabaikan (bukan 500). */
  private readonly FILTER_COLUMNS: readonly string[] = [
    ...this.TEXT_COLUMNS,
    ...this.DATE_COLUMNS,
    ...this.DATETIME_COLUMNS,
  ];
  /** sortBy berupa id diurutkan menurut namanya. */
  private readonly SORT_ALIAS: Readonly<Record<string, string>> = {
    relasi_id: 'relasi_text',
    bank_id: 'bank_text',
    alatbayar_id: 'alatbayar_text',
    coakasmasuk: 'coakasmasuk_text',
  };
  private readonly SORTABLE: ReadonlySet<string> = new Set(this.FILTER_COLUMNS);

  constructor(
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
    private readonly pengembaliankasgantungdetailService: PengembaliankasgantungdetailService,
    private readonly penerimaanheaderService: PenerimaanheaderService,
  ) {}

  /**
   * Sumber data grid/report/export: view `vpengembaliankasgantungheader`
   * (header + nama relasi/bank/coa/alat bayar + link bukti penerimaan),
   * migration `20261216000002_create_vpengembaliankasgantung.ts`. Dialiaskan
   * `u`. Tulis tetap ke tabel.
   */
  private source(): string {
    return `${this.viewName} as u`;
  }

  private rowColumns(db: Knex): (string | Knex.Raw)[] {
    return [
      'u.id',
      'u.nobukti',
      db.raw("to_char(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
      'u.keterangan',
      'u.bank_id',
      'u.penerimaan_nobukti',
      'u.coakasmasuk',
      'u.relasi_id',
      'u.alatbayar_id',
      'u.statusformat',
      'u.info',
      'u.modifiedby',
      db.raw("to_char(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("to_char(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      'u.relasi_text',
      'u.bank_text',
      'u.coakasmasuk_text',
      'u.alatbayar_text',
      'u.link',
    ];
  }

  private findRow(
    id: string,
    db: Knex,
  ): Promise<PengembalianKasGantungHeaderRow | undefined> {
    return db
      .from(this.source())
      .select(this.rowColumns(db))
      .where('u.id', id)
      .first();
  }

  /**
   * Filter FilterGrid: periode `tglDari`/`tglSampai` (DD-MM-YYYY, rentang
   * setengah terbuka [dari, sampai+1) supaya index tglbukti terpakai) dan
   * `bank_id` (exact). Nilai tidak valid diabaikan.
   */
  private applyPeriode(qb: Knex.QueryBuilder, filters: Filters = {}): void {
    const dari = formatDateToSQL(String(filters?.tglDari ?? ''));
    const sampai = formatDateToSQL(String(filters?.tglSampai ?? ''));
    if (dari) qb.andWhereRaw('u.tglbukti >= ?::date', [dari]);
    if (sampai) qb.andWhereRaw('u.tglbukti < ?::date + 1', [sampai]);
    const bankId = String(filters?.bank_id ?? '').trim();
    if (bankId) qb.andWhere('u.bank_id', bankId);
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

  // ─── Normalisasi payload ───────────────────────────────────────────────────

  /** Id referensi opsional: kosong -> null, selain itu apa adanya (uuid text). */
  private optionalId(value: unknown): string | null {
    const text = String(value ?? '').trim();
    return text ? text : null;
  }

  /** Nilai header yang disimpan; DTO sudah memvalidasi, pipe tidak mentransformasi. */
  private toHeaderData(dto: CreatePengembaliankasgantungheaderDto): HeaderData {
    const keterangan = String(dto.keterangan ?? '')
      .trim()
      .toUpperCase();
    return {
      tglbukti: formatDateToSQL(dto.tglbukti),
      keterangan: keterangan || null,
      relasi_id: this.optionalId(dto.relasi_id),
      alatbayar_id: this.optionalId(dto.alatbayar_id),
      modifiedby: dto.modifiedby ?? '',
    };
  }

  private toDetailInputs(
    dto: CreatePengembaliankasgantungheaderDto,
  ): DetailInput[] {
    return (dto.details ?? []).map((row) => {
      const keterangan = String(row.keterangan ?? '')
        .trim()
        .toUpperCase();
      return {
        // Nomor bukti adalah kunci: disimpan apa adanya (tanpa ubah huruf).
        kasgantung_nobukti: kasgantungNobuktiOf(row),
        keterangan: keterangan || null,
        nominal: normalizeNominal(row.nominal) as string,
      };
    });
  }

  // ─── Validasi ──────────────────────────────────────────────────────────────

  /** Relasi & alat bayar (opsional) harus ada; error ditempel di field-nya. */
  private async assertReferensiAda(
    data: HeaderData,
    trx: Knex.Transaction,
  ): Promise<void> {
    const issues: Issue[] = [];
    if (
      data.relasi_id &&
      !(await trx('relasi').where('id', data.relasi_id).first('id'))
    ) {
      issues.push({
        path: ['relasi_id'],
        message: 'RELASI YANG DIPILIH TIDAK DITEMUKAN',
      });
    }
    if (
      data.alatbayar_id &&
      !(await trx('alatbayar').where('id', data.alatbayar_id).first('id'))
    ) {
      issues.push({
        path: ['alatbayar_id'],
        message: 'ALAT BAYAR YANG DIPILIH TIDAK DITEMUKAN',
      });
    }
    if (issues.length) throw new BadRequestException(issues);
  }

  /**
   * Nominal tiap baris tidak boleh melebihi sisa kas gantungnya, yaitu total
   * kas gantung dikurangi pengembalian di bukti LAIN (bukti ini dikecualikan
   * saat update). Rumus sisanya sama dengan lookup kas gantung
   * (KasgantungheaderService.getKasGantung). Baris kas gantung dikunci
   * (FOR UPDATE) lebih dulu supaya dua pengembalian bersamaan atas kas gantung
   * yang sama tidak sama-sama lolos.
   */
  private async assertSisaCukup(
    rows: DetailInput[],
    headerId: string | null,
    trx: Knex.Transaction,
  ): Promise<void> {
    const nomor = [...new Set(rows.map((r) => r.kasgantung_nobukti))].sort();
    if (!nomor.length) return;

    const ada: string[] = (
      await trx('kasgantungheader')
        .select('nobukti')
        .whereIn('nobukti', nomor)
        .orderBy('nobukti')
        .forUpdate()
    ).map((row: { nobukti: string }) => String(row.nobukti));

    const totals: { nobukti: string; total: string }[] = await trx(
      'kasgantungdetail as kd',
    )
      .select('kd.nobukti', trx.raw('SUM(kd.nominal::numeric)::text AS total'))
      .whereIn('kd.nobukti', nomor)
      .groupBy('kd.nobukti');
    const kembali: { kasgantung_nobukti: string; total: string }[] = await trx(
      'pengembaliankasgantungdetail as p',
    )
      .select(
        'p.kasgantung_nobukti',
        trx.raw('SUM(p.nominal::numeric)::text AS total'),
      )
      .whereIn('p.kasgantung_nobukti', nomor)
      .modify((qb) => {
        if (headerId) qb.whereNot('p.pengembaliankasgantung_id', headerId);
      })
      .groupBy('p.kasgantung_nobukti');

    const totalBy = new Map(totals.map((r) => [r.nobukti, toCents(r.total)]));
    const kembaliBy = new Map(
      kembali.map((r) => [r.kasgantung_nobukti, toCents(r.total)]),
    );
    const adaSet = new Set(ada);

    const issues: Issue[] = [];
    rows.forEach((row, index) => {
      const key = row.kasgantung_nobukti;
      if (!adaSet.has(key) || !totalBy.has(key)) {
        issues.push({
          path: ['details', index, 'kasgantung_nobukti'],
          message: `KAS GANTUNG ${key} TIDAK DITEMUKAN`,
        });
        return;
      }
      const sisa = (totalBy.get(key) ?? 0n) - (kembaliBy.get(key) ?? 0n);
      if (toCents(row.nominal) > sisa) {
        issues.push({
          path: ['details', index, 'nominal'],
          message:
            `NOMINAL KAS GANTUNG ${key} MELEBIHI SISA ` +
            `(SISA ${formatCents(sisa < 0n ? 0n : sisa)})`,
        });
      }
    });
    if (issues.length) throw new BadRequestException(issues);
  }

  /**
   * Format penomoran (bank.formatpenerimaangantung) + parameternya: MEMO =
   * postingdari bukti penerimaan, COA = coa lawan (kas gantung) rincian
   * penerimaan dan jurnalnya.
   */
  private async getFormatPenerimaanGantung(
    bankId: string,
    trx: Knex.Transaction,
  ): Promise<FormatPenerimaanGantung> {
    const bank = await trx('bank as b')
      .select('b.coa', 'b.formatpenerimaangantung', 'p.grp', 'p.subgrp')
      .leftJoin('parameter as p', 'p.id', 'b.formatpenerimaangantung')
      .where('b.id', bankId)
      .first();
    if (!bank) {
      throw new BadRequestException([
        { path: ['bank_id'], message: 'KAS/BANK YANG DIPILIH TIDAK DITEMUKAN' },
      ]);
    }
    if (!bank.formatpenerimaangantung || !bank.grp) {
      throw new BadRequestException([
        {
          path: ['bank_id'],
          message: 'FORMAT PENERIMAAN GANTUNG UNTUK BANK INI BELUM DIATUR',
        },
      ]);
    }

    const memo = await trx('parameter')
      .select(
        trx.raw(`JSON_VALUE(${MEMO_JSON}, '$.MEMO') AS memo_nama`),
        trx.raw(`JSON_VALUE(${MEMO_JSON}, '$.COA') AS coa_nama`),
      )
      .where('id', bank.formatpenerimaangantung)
      .first();

    return {
      grp: String(bank.grp),
      subgrp: String(bank.subgrp),
      statusformat: String(bank.formatpenerimaangantung),
      bankCoa: bank.coa ? String(bank.coa) : null,
      postingdari: memo?.memo_nama ?? null,
      coaKasGantung: memo?.coa_nama ?? null,
    };
  }

  private async getCabangId(trx: Knex.Transaction): Promise<string> {
    const row = await trx('parameter')
      .select(trx.raw(`JSON_VALUE(${MEMO_JSON}, '$.CABANG_ID') AS cabang_id`))
      .where({ grp: 'CABANG', subgrp: 'CABANG' })
      .first();
    if (!row?.cabang_id) {
      throw new InternalServerErrorException(
        'PARAMETER CABANG BELUM DIATUR. HUBUNGI ADMIN.',
      );
    }
    return String(row.cabang_id);
  }

  // ─── Penerimaan pasangan ───────────────────────────────────────────────────

  /** Rincian penerimaan untuk satu kas gantung (coa lawan = coa kas gantung). */
  private toPenerimaanDetail(
    row: DetailInput,
    nobukti: string,
    coa: string | null,
    modifiedby: string,
  ) {
    return {
      coa,
      keterangan: row.keterangan,
      nominal: row.nominal,
      pengembaliankasgantung_nobukti: nobukti,
      modifiedby,
    };
  }

  /**
   * Tautkan setiap kas gantung ke rincian penerimaan pasangannya
   * (`penerimaandetail_id`). Tautan lama dipertahankan bila barisnya masih
   * ada; rincian yang baru dibuat PenerimaanheaderService tidak mengembalikan
   * id-nya, jadi dicocokkan menurut isi (nominal + keterangan) di antara baris
   * yang belum tertaut. Baris berisi sama saling tertukar pun tetap benar:
   * coa, nominal, dan keterangannya identik.
   */
  private async pairPenerimaanDetails(
    rows: DetailInput[],
    linked: (string | null)[],
    penerimaanId: string,
    trx: Knex.Transaction,
  ): Promise<(string | null)[]> {
    const penerimaanRows: {
      id: string;
      keterangan: string | null;
      nominal: string;
    }[] = await trx('penerimaandetail')
      .select('id', 'keterangan', trx.raw('nominal::text AS nominal'))
      .where('penerimaan_id', penerimaanId)
      .orderBy('id');

    const claimed = new Set(linked.filter((id): id is string => !!id));
    const pick = (match: (r: (typeof penerimaanRows)[number]) => boolean) => {
      const found = penerimaanRows.find(
        (r) => !claimed.has(String(r.id)) && match(r),
      );
      if (found) claimed.add(String(found.id));
      return found ? String(found.id) : null;
    };

    return rows.map((row, index) => {
      if (linked[index]) return linked[index];
      const nominal = toCents(row.nominal);
      return (
        pick(
          (r) =>
            toCents(r.nominal) === nominal &&
            (r.keterangan ?? null) === (row.keterangan ?? null),
        ) ?? pick((r) => toCents(r.nominal) === nominal)
      );
    });
  }

  // ─── Lock edit ─────────────────────────────────────────────────────────────

  /** Kunci edit milik pengguna LAIN yang belum kedaluwarsa (5 menit). */
  private activeLockByOther(
    table: string,
    id: string,
    username: string,
    db: Knex,
  ): Promise<{ editing_by: string } | undefined> {
    // Kedaluwarsa dihitung di DB (editing_at timestamptz vs now()), bebas
    // dari zona waktu server aplikasi.
    return db('locks')
      .select('editing_by')
      .where({ table, tableid: id })
      .whereNot('editing_by', username)
      .whereRaw(`editing_at > now() - interval '${LOCK_MINUTES} minutes'`)
      .first();
  }

  private async assertTidakDikunci(
    table: string,
    id: string,
    username: string,
    db: Knex,
  ): Promise<void> {
    const lock = await this.activeLockByOther(table, id, username, db);
    if (lock) {
      const what = table === this.tableName ? 'DATA' : 'BUKTI PENERIMAANNYA';
      throw new ConflictException(
        `${what} SEDANG DIEDIT OLEH ${String(lock.editing_by).toUpperCase()}. ` +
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
        return {
          status: 'failed',
          message: 'DATA PENGEMBALIAN KAS GANTUNG TIDAK DITEMUKAN.',
        };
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
        const lock = await this.activeLockByOther(
          this.tableName,
          id,
          username,
          trx,
        );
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
        'GAGAL MEMERIKSA DATA PENGEMBALIAN KAS GANTUNG.',
        'simpan',
      );
    }
  }

  // ─── Error ─────────────────────────────────────────────────────────────────

  /**
   * Error PG -> HTTP. 23505 = nomor bukti kembar (race running number antar
   * request); 23503 saat simpan = referensi tidak ada, saat hapus = masih
   * dipakai data lain.
   */
  private toHttpError(
    error: unknown,
    fallback: string,
    aksi: 'simpan' | 'hapus',
  ): HttpException {
    if (error instanceof HttpException) return error;
    const { code } = (error ?? {}) as { code?: string };
    if (code === '23505') {
      return new ConflictException(
        'NOMOR BUKTI SUDAH DIPAKAI TRANSAKSI LAIN. SILAKAN SIMPAN ULANG.',
      );
    }
    if (code === '23503') {
      return aksi === 'hapus'
        ? new ConflictException(
            'DATA TIDAK DAPAT DIHAPUS KARENA MASIH DIGUNAKAN PADA DATA LAIN.',
          )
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
    const pagedData: Record<number, PengembalianKasGantungHeaderRow[]> = {};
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
   * Simpan pengembalian beserta bukti penerimaan pasangannya (dan jurnalnya,
   * lewat PenerimaanheaderService) dalam satu transaksi.
   */
  async create(
    dto: CreatePengembaliankasgantungheaderDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { newItem: PengembalianKasGantungHeaderRow }> {
    try {
      const data = this.toHeaderData(dto);
      const bankId = String(dto.bank_id).trim();
      const rows = this.toDetailInputs(dto);

      await this.assertReferensiAda(data, trx);
      const format = await this.getFormatPenerimaanGantung(bankId, trx);
      await this.assertSisaCukup(rows, null, trx);

      const nobukti = await this.runningNumberService.generateRunningNumber(
        trx,
        format.grp,
        format.subgrp,
        this.tableName,
        String(data.tglbukti),
        await this.getCabangId(trx),
      );
      // COA kas masuk dari form; bila kosong, coa bank (sama dengan penerimaan).
      const coakasmasuk = this.optionalId(dto.coakasmasuk) ?? format.bankCoa;

      // Bukti penerimaan dibuat lebih dulu supaya nomornya bisa disimpan di
      // header ini. withGridPosition dimatikan: grid penerimaan tidak sedang
      // menunggu hasil simpan ini.
      const penerimaan = await this.penerimaanheaderService.create(
        {
          tglbukti: data.tglbukti,
          keterangan: data.keterangan,
          bank_id: bankId,
          relasi_id: data.relasi_id,
          alatbayar_id: data.alatbayar_id,
          postingdari: format.postingdari,
          coakasmasuk,
          modifiedby: data.modifiedby,
          details: rows.map((row) => ({
            id: '0',
            ...this.toPenerimaanDetail(
              row,
              nobukti,
              format.coaKasGantung,
              data.modifiedby,
            ),
          })),
        },
        trx,
        { withGridPosition: false },
      );
      const penerimaanHeader = penerimaan.newItem as {
        id: string;
        nobukti: string;
      };

      const id = await uuidV7(trx);
      const now = this.utilsService.getTime();
      await trx(this.tableName).insert({
        id,
        nobukti,
        ...data,
        bank_id: bankId,
        coakasmasuk,
        penerimaan_nobukti: penerimaanHeader.nobukti,
        statusformat: format.statusformat,
        created_at: now,
        updated_at: now,
      });

      const penerimaandetailIds = await this.pairPenerimaanDetails(
        rows,
        rows.map(() => null),
        String(penerimaanHeader.id),
        trx,
      );
      await this.pengembaliankasgantungdetailService.create(
        this.toDetailPayload(rows, penerimaandetailIds, nobukti, data),
        id,
        trx,
      );

      const newItem = (await this.findRow(
        id,
        trx,
      )) as PengembalianKasGantungHeaderRow;
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD PENGEMBALIAN KAS GANTUNG',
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
      throw this.toHttpError(
        error,
        'GAGAL MENYIMPAN DATA PENGEMBALIAN KAS GANTUNG.',
        'simpan',
      );
    }
  }

  private toDetailPayload(
    rows: DetailInput[],
    penerimaandetailIds: (string | null)[],
    nobukti: string,
    data: HeaderData,
  ): PengembalianKasGantungDetailPayload[] {
    return rows.map((row, index) => ({
      nobukti,
      kasgantung_nobukti: row.kasgantung_nobukti,
      keterangan: row.keterangan,
      nominal: row.nominal,
      penerimaandetail_id: penerimaandetailIds[index] ?? null,
      modifiedby: data.modifiedby,
    }));
  }

  async findAll(
    params: FindAllParams,
    db: Knex,
  ): Promise<PengembalianKasGantungHeaderListResult> {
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

      const data: PengembalianKasGantungHeaderRow[] = await query;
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
        'Gagal mengambil data pengembalian kas gantung',
        (error as Error)?.stack,
      );
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA PENGEMBALIAN KAS GANTUNG.',
      );
    }
  }

  /** Satu bukti: header + seluruh rinciannya (urutan input). */
  async findOne(
    id: string,
    db: Knex,
  ): Promise<{
    data: PengembalianKasGantungHeaderRow;
    details: PengembalianKasGantungDetailRow[];
  }> {
    try {
      const header = await this.findRow(id, db);
      if (!header) {
        throw new NotFoundException(
          'DATA PENGEMBALIAN KAS GANTUNG TIDAK DITEMUKAN.',
        );
      }

      const { data: details } =
        await this.pengembaliankasgantungdetailService.findAll(
          header.nobukti,
          {
            pagination: { page: 1, limit: 0 },
            sort: { sortBy: 'created_at', sortDirection: 'asc' },
          },
          db,
        );
      return { data: header, details };
    } catch (error) {
      throw this.toHttpError(
        error,
        'GAGAL MENGAMBIL DATA PENGEMBALIAN KAS GANTUNG.',
        'simpan',
      );
    }
  }

  /**
   * Ubah tanggal, keterangan, relasi, alat bayar, dan rincian. Kas/bank dan COA
   * kas masuk tetap nilai tersimpan: keduanya menentukan format nomor dan
   * jurnal bukti penerimaan pasangannya. Bukti penerimaan (dan jurnalnya)
   * ikut diperbarui di transaksi yang sama.
   */
  async update(
    id: string,
    dto: UpdatePengembaliankasgantungheaderDto & GridContext,
    trx: Knex.Transaction,
  ): Promise<GridWindow & { updatedItem: PengembalianKasGantungHeaderRow }> {
    try {
      // tglbukti sebagai teks 'YYYY-MM-DD' supaya hasChanges membandingkan
      // nilai yang sebanding dengan hasil formatDateToSQL.
      const existing:
        | {
            nobukti: string;
            tglbukti: string | null;
            keterangan: string | null;
            relasi_id: string | null;
            alatbayar_id: string | null;
            bank_id: string;
            coakasmasuk: string | null;
            penerimaan_nobukti: string | null;
          }
        | undefined = await trx(this.tableName)
        .select(
          'nobukti',
          trx.raw("to_char(tglbukti, 'YYYY-MM-DD') as tglbukti"),
          'keterangan',
          'relasi_id',
          'alatbayar_id',
          'bank_id',
          'coakasmasuk',
          'penerimaan_nobukti',
        )
        .where('id', id)
        .first();
      if (!existing) {
        throw new NotFoundException(
          'DATA PENGEMBALIAN KAS GANTUNG TIDAK DITEMUKAN.',
        );
      }

      const data = this.toHeaderData(dto);
      const rows = this.toDetailInputs(dto);
      await this.assertTidakDikunci(this.tableName, id, data.modifiedby, trx);
      await this.assertReferensiAda(data, trx);
      await this.assertSisaCukup(rows, id, trx);

      // Nomor bukti tidak pernah berubah, apa pun isi body.
      const nobukti = String(existing.nobukti);
      const penerimaan: { id: string; nobukti: string } | undefined =
        existing.penerimaan_nobukti
          ? await trx('penerimaanheader')
              .select('id', 'nobukti')
              .where('nobukti', existing.penerimaan_nobukti)
              .first()
          : undefined;

      let penerimaandetailIds: (string | null)[] = rows.map(() => null);
      if (penerimaan) {
        await this.assertTidakDikunci(
          'penerimaanheader',
          String(penerimaan.id),
          data.modifiedby,
          trx,
        );
        const format = await this.getFormatPenerimaanGantung(
          String(existing.bank_id),
          trx,
        );
        const linked = await this.existingPenerimaanLinks(
          id,
          String(penerimaan.id),
          rows,
          trx,
        );

        await this.penerimaanheaderService.update(
          String(penerimaan.id),
          {
            // Ikut tanggal HASIL EDIT: penerimaan dan jurnalnya harus
            // setanggal dengan bukti pengembaliannya.
            tglbukti: data.tglbukti,
            keterangan: data.keterangan,
            relasi_id: data.relasi_id,
            bank_id: existing.bank_id,
            alatbayar_id: data.alatbayar_id,
            coakasmasuk: existing.coakasmasuk,
            // Penanda bagi PenerimaanheaderService bahwa id rincian dikirim
            // lewat `penerimaandetail_id` (alur pengembalian kas gantung);
            // undefined = rincian baru.
            penerimaan_nobukti: penerimaan.nobukti,
            modifiedby: data.modifiedby,
            details: rows.map((row, index) => ({
              penerimaandetail_id: linked[index] ?? undefined,
              ...this.toPenerimaanDetail(
                row,
                nobukti,
                format.coaKasGantung,
                data.modifiedby,
              ),
            })),
          },
          trx,
          { withGridPosition: false },
        );
        penerimaandetailIds = await this.pairPenerimaanDetails(
          rows,
          linked,
          String(penerimaan.id),
          trx,
        );
      }

      const detail = await this.pengembaliankasgantungdetailService.create(
        this.toDetailPayload(rows, penerimaandetailIds, nobukti, data),
        id,
        trx,
      );

      const { modifiedby, ...fields } = data;
      const headerChanged = this.utilsService.hasChanges(fields, existing);
      const detailChanged =
        detail.inserted + detail.updated + detail.deleted > 0;
      if (headerChanged || detailChanged) {
        // Hanya kolom form; bank, coa, nomor, dan statusformat tidak tersentuh.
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

      const updatedItem = (await this.findRow(
        id,
        trx,
      )) as PengembalianKasGantungHeaderRow;
      const grid = await this.buildGridWindow(id, dto, trx);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT PENGEMBALIAN KAS GANTUNG',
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
      throw this.toHttpError(
        error,
        'GAGAL MENGUBAH DATA PENGEMBALIAN KAS GANTUNG.',
        'simpan',
      );
    }
  }

  /**
   * Tautan penerimaandetail yang tersimpan untuk tiap kas gantung yang masih
   * dikirim, hanya bila rinciannya masih ada di bukti penerimaan itu. Id yang
   * sudah hilang dikirim sebagai rincian baru; kalau dikirim apa adanya,
   * PenerimaanheaderService meng-update baris yang tidak ada dan rinciannya
   * lenyap.
   */
  private async existingPenerimaanLinks(
    headerId: string,
    penerimaanId: string,
    rows: DetailInput[],
    trx: Knex.Transaction,
  ): Promise<(string | null)[]> {
    const saved: {
      kasgantung_nobukti: string;
      penerimaandetail_id: string | null;
    }[] = await trx('pengembaliankasgantungdetail')
      .select('kasgantung_nobukti', 'penerimaandetail_id')
      .where('pengembaliankasgantung_id', headerId);
    const valid = new Set(
      (
        await trx('penerimaandetail')
          .where('penerimaan_id', penerimaanId)
          .pluck('id')
      ).map(String),
    );
    const byKasgantung = new Map(
      saved.map((r) => [String(r.kasgantung_nobukti), r.penerimaandetail_id]),
    );

    const used = new Set<string>();
    return rows.map((row) => {
      const linkedId = byKasgantung.get(row.kasgantung_nobukti);
      const key = linkedId ? String(linkedId) : '';
      if (!key || !valid.has(key) || used.has(key)) return null;
      used.add(key);
      return key;
    });
  }

  /**
   * Hapus pengembalian beserta bukti penerimaan pasangannya (dan jurnalnya).
   * Urutan: detail -> header -> penerimaan, karena header memegang
   * `penerimaan_nobukti` dan detail memegang `penerimaandetail_id`.
   */
  async delete(
    id: string,
    trx: Knex.Transaction,
    modifiedby: string,
  ): Promise<{
    status: number;
    message: string;
    deletedData: PengembalianKasGantungHeaderRow;
  }> {
    try {
      const existing = await this.findRow(id, trx);
      if (!existing) {
        throw new NotFoundException(
          'DATA PENGEMBALIAN KAS GANTUNG TIDAK DITEMUKAN.',
        );
      }
      await this.assertTidakDikunci(this.tableName, id, modifiedby, trx);

      const penerimaan: { id: string } | undefined = existing.penerimaan_nobukti
        ? await trx('penerimaanheader')
            .select('id')
            .where('nobukti', existing.penerimaan_nobukti)
            .first()
        : undefined;
      if (penerimaan) {
        await this.assertTidakDikunci(
          'penerimaanheader',
          String(penerimaan.id),
          modifiedby,
          trx,
        );
      }

      await this.pengembaliankasgantungdetailService.deleteByHeader(
        id,
        existing.nobukti,
        modifiedby,
        trx,
      );
      await trx(this.tableName).where('id', id).delete();
      if (penerimaan) {
        await this.penerimaanheaderService.delete(
          String(penerimaan.id),
          trx,
          modifiedby,
        );
      }
      await trx('locks').where({ table: this.tableName, tableid: id }).delete();

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE PENGEMBALIAN KAS GANTUNG',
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
      throw this.toHttpError(
        error,
        'GAGAL MENGHAPUS DATA PENGEMBALIAN KAS GANTUNG.',
        'hapus',
      );
    }
  }

  // ─── Report & export (per bukti) ───────────────────────────────────────────

  /**
   * Data LaporanPengembalianKasGantung.mrt: datasource `data` (satu baris
   * header) dan `detail` (rincian kas gantung). Nominal dikirim sebagai angka
   * (Sum di template); terbilang dihitung dari total dalam sen supaya tidak
   * meleset satu rupiah karena pembulatan float.
   */
  async loadReportData(
    id: string,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: Knex,
  ): Promise<Record<string, Record<string, unknown>[]>> {
    const { data: header, details } = await this.findOne(id, db);

    const totalCents = details.reduce(
      (sum, row) => sum + toCents(row.nominal),
      0n,
    );

    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return {
      data: [
        {
          ...header,
          // Nama field yang dibaca template lama.
          relasi_nama: header.relasi_text,
          bank_nama: header.bank_text,
          alatbayar_nama: header.alatbayar_text,
          judullaporan: judullaporan ?? 'LAPORAN PENGEMBALIAN KAS GANTUNG',
          usercetak: username,
          tglcetak,
          terbilang: numberToTerbilang(Number(totalCents) / 100),
          judul: 'PT. TRANSPORINDO AGUNG SEJAHTERA',
        },
      ],
      detail: details.map((row) => ({
        ...row,
        nominal: Number(row.nominal ?? 0),
      })),
    };
  }

  /**
   * Data master satu bukti untuk blok info di atas tabel rincian dan nama
   * file; diambil SEBELUM job export dimulai supaya id yang tidak ada
   * langsung 404, bukan gagal di tengah job.
   */
  async loadExportBuktiHeader(
    id: string,
    db: Knex,
  ): Promise<PengembalianKasGantungExportHeader> {
    const header: PengembalianKasGantungExportHeader | undefined = await db
      .from(this.source())
      .select([
        'u.nobukti',
        db.raw("to_char(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
        'u.keterangan',
        'u.penerimaan_nobukti',
        'u.relasi_text',
        'u.bank_text',
        'u.coakasmasuk_text',
      ])
      .where('u.id', id)
      .first();
    if (!header) {
      throw new NotFoundException(
        'DATA PENGEMBALIAN KAS GANTUNG TIDAK DITEMUKAN.',
      );
    }
    return header;
  }

  /**
   * Rincian satu bukti, urutan input. Dikembalikan sebagai query (bukan array)
   * supaya ExportJobService bisa men-stream-nya lewat cursor.
   */
  buildExportBuktiQuery(nobukti: string, db: Knex): Knex.QueryBuilder {
    return db
      .from('vpengembaliankasgantungdetail as d')
      .select([
        'd.nobukti',
        'd.kasgantung_nobukti',
        db.raw(
          "to_char(d.kasgantung_tglbukti, 'DD-MM-YYYY') as kasgantung_tglbukti",
        ),
        'd.keterangan',
        'd.nominal',
      ])
      .where('d.nobukti', nobukti)
      .orderBy('d.created_at', 'asc')
      .orderBy('d.id', 'asc');
  }

  /** Jumlah baris rincian — dipakai untuk progres export. */
  async countExportBuktiRows(nobukti: string, db: Knex): Promise<number> {
    const result = await db
      .from('vpengembaliankasgantungdetail as d')
      .count('d.id as total')
      .where('d.nobukti', nobukti)
      .first();
    return Number(result?.total ?? 0);
  }

  /** Sheet export per bukti: blok master di atas, rincian + TOTAL di bawah. */
  buildExportBuktiSheet(
    header: PengembalianKasGantungExportHeader,
  ): ExportSheetDefinition {
    return {
      sheetName: 'Pengembalian Kas Gantung',
      titleLines: [
        'PT. TRANSPORINDO AGUNG SEJAHTERA',
        'LAPORAN PENGEMBALIAN KAS GANTUNG',
        String(header.nobukti ?? ''),
      ],
      infoLines: [
        { label: 'NO BUKTI', value: header.nobukti },
        { label: 'TGL BUKTI', value: header.tglbukti },
        { label: 'KETERANGAN', value: header.keterangan },
        { label: 'RELASI', value: header.relasi_text },
        { label: 'BANK / KAS', value: header.bank_text },
        { label: 'COA KAS MASUK', value: header.coakasmasuk_text },
        { label: 'NO BUKTI PENERIMAAN', value: header.penerimaan_nobukti },
      ],
      headers: [
        'NO.',
        'NO BUKTI',
        'NO BUKTI KAS GANTUNG',
        'TGL BUKTI KAS GANTUNG',
        'KETERANGAN',
        'NOMINAL',
      ],
      columnFormats: [
        null,
        null,
        null,
        null,
        null,
        { numFmt: EXCEL_FORMAT.RUPIAH_DESIMAL },
      ],
      totalRow: { sumColumns: [5] },
      mapRow: (
        row: PengembalianKasGantungExportDetailRow,
        rowNumber: number,
      ) => [
        rowNumber,
        row.nobukti,
        row.kasgantung_nobukti,
        row.kasgantung_tglbukti,
        row.keterangan,
        row.nominal,
      ],
    };
  }
}
