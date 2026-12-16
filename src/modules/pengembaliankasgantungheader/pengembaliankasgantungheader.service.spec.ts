import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import knexFactory, { Knex } from 'knex';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { LocksService } from 'src/modules/locks/locks.service';
import { PenerimaanheaderService } from 'src/modules/penerimaanheader/penerimaanheader.service';
import { PengembaliankasgantungdetailService } from 'src/modules/pengembaliankasgantungdetail/pengembaliankasgantungdetail.service';
import { RunningNumberService } from 'src/modules/running-number/running-number.service';
import { autoMocker } from 'src/test/automock';
import { numberToTerbilang } from 'src/utils/terbilang';
import { UtilsService } from 'src/utils/utils.service';
import {
  CreatePengembaliankasgantungheaderSchema,
  normalizeNominal,
} from './dto/create-pengembaliankasgantungheader.dto';
import {
  formatCents,
  PengembaliankasgantungheaderService,
  toCents,
} from './pengembaliankasgantungheader.service';

// uuidV7 membaca kode cabang & get_uuid_v7() dari DB; di sini cukup id palsu.
jest.mock('src/utils/utils.service', () => {
  const actual = jest.requireActual<Record<string, unknown>>(
    'src/utils/utils.service',
  );
  return { ...actual, uuidV7: () => Promise.resolve('id-baru') };
});

type Op = {
  table: string;
  action: 'delete' | 'update' | 'insert';
  where: unknown[];
  payload?: unknown;
};

/**
 * Transaksi palsu. Semua method rantai mengembalikan builder; `first()` =
 * `firsts[table]`, `await` / `pluck()` = `lists[table]`. insert/update/delete
 * dicatat di `ops` (dan namanya di `log`, untuk memeriksa urutan).
 */
function fakeTrx(
  firsts: Record<string, unknown> = {},
  lists: Record<string, Record<string, unknown>[]> = {},
  log: string[] = [],
) {
  const ops: Op[] = [];
  const whereNots: { table: string; args: unknown[] }[] = [];
  const trx = (table: string) => {
    const where: unknown[] = [];
    const record = (action: Op['action'], payload?: unknown) => {
      ops.push({ table, action, where, payload });
      log.push(`${action}:${table}`);
      return Promise.resolve(1);
    };
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    Object.assign(builder, {
      select: chain,
      whereIn: chain,
      whereRaw: chain,
      leftJoin: chain,
      orderBy: chain,
      groupBy: chain,
      forUpdate: chain,
      where: (...args: unknown[]) => {
        where.push(args.length === 1 ? args[0] : args);
        return builder;
      },
      whereNot: (...args: unknown[]) => {
        whereNots.push({ table, args });
        return builder;
      },
      modify: (cb: (qb: unknown) => void) => {
        cb(builder);
        return builder;
      },
      first: () => Promise.resolve(firsts[table]),
      pluck: (col: string) =>
        Promise.resolve((lists[table] ?? []).map((row) => row[col])),
      then: (
        resolve: (v: unknown) => unknown,
        reject?: (e: unknown) => unknown,
      ) => Promise.resolve(lists[table] ?? []).then(resolve, reject),
      insert: (payload: unknown) => record('insert', payload),
      update: (payload: unknown) => record('update', payload),
      delete: () => record('delete'),
    });
    return builder;
  };
  const fn = Object.assign(trx, { raw: (sql: string) => sql });
  return { trx: fn as unknown as Knex.Transaction, ops, whereNots };
}

type GridWindow = {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, unknown[]>;
};

type DetailInput = {
  kasgantung_nobukti: string;
  keterangan: string | null;
  nominal: string;
};

/** Akses method privat tanpa `any`. */
type Internals = {
  findRow: (id: string, db: Knex) => Promise<unknown>;
  buildGridWindow: (id: string, ctx: unknown, db: Knex) => Promise<GridWindow>;
  resolveOrder: (
    sortBy?: string,
    sortDirection?: string,
  ) => { col: string; dir: 'asc' | 'desc' };
  applyFilters: (
    qb: Knex.QueryBuilder,
    filters?: Record<string, string>,
    search?: string,
  ) => void;
  toHeaderData: (dto: Record<string, unknown>) => Record<string, unknown>;
  toDetailInputs: (dto: Record<string, unknown>) => DetailInput[];
  toHttpError: (
    error: unknown,
    fallback: string,
    aksi: 'simpan' | 'hapus',
  ) => HttpException;
  assertSisaCukup: (
    rows: DetailInput[],
    headerId: string | null,
    trx: Knex.Transaction,
  ) => Promise<void>;
  assertReferensiAda: (data: unknown, trx: Knex.Transaction) => Promise<void>;
  getFormatPenerimaanGantung: (
    bankId: string,
    trx: Knex.Transaction,
  ) => Promise<unknown>;
  getCabangId: (trx: Knex.Transaction) => Promise<string>;
  pairPenerimaanDetails: (
    rows: DetailInput[],
    linked: (string | null)[],
    penerimaanId: string,
    trx: Knex.Transaction,
  ) => Promise<(string | null)[]>;
  existingPenerimaanLinks: (
    headerId: string,
    penerimaanId: string,
    rows: DetailInput[],
    trx: Knex.Transaction,
  ) => Promise<(string | null)[]>;
};

const GRID: GridWindow = {
  itemIndex: 0,
  pageNumber: 1,
  fetchedPages: [1],
  pagedData: { 1: [] },
};

const ROW = {
  id: 'id-1',
  nobukti: 'PKG 0001/XII/2026',
  tglbukti: '16-12-2026',
  keterangan: 'TES',
  bank_id: 'B-1',
  penerimaan_nobukti: 'PNR 0001/XII/2026',
  coakasmasuk: '01.01.01',
  relasi_id: null,
  alatbayar_id: null,
  statusformat: 'F-1',
  info: null,
  modifiedby: 'ADMIN',
  created_at: null,
  updated_at: null,
  relasi_text: 'PT A',
  bank_text: 'KAS',
  coakasmasuk_text: 'KAS BESAR',
  alatbayar_text: null,
  link: null,
};

const FORMAT = {
  grp: 'PENERIMAAN GANTUNG',
  subgrp: 'KAS',
  statusformat: 'F-1',
  bankCoa: '01.01.01',
  postingdari: 'PENGEMBALIAN KAS GANTUNG',
  coaKasGantung: '01.05.01',
};

const validDto = {
  tglbukti: '16-12-2026',
  bank_id: ' B-1 ',
  relasi_id: '',
  alatbayar_id: null,
  coakasmasuk: '',
  keterangan: ' kembali  kas ',
  details: [
    {
      id: 9,
      nobukti: 'KG 0001/XII/2026',
      keterangan: 'sisa',
      nominal: '100,000',
    },
  ],
  modifiedby: 'ADMIN',
};

const responseOf = (e: unknown) =>
  (e as HttpException).getResponse() as { message: unknown };

describe('CreatePengembaliankasgantungheaderSchema', () => {
  const issuesOf = (dto: unknown) => {
    const result = CreatePengembaliankasgantungheaderSchema.safeParse(dto);
    return result.success
      ? []
      : result.error.issues.map((i) => ({ path: i.path, message: i.message }));
  };

  it('payload grid (nobukti kas gantung di `nobukti`) lolos', () => {
    expect(issuesOf(validDto)).toEqual([]);
  });

  it('nominal 0, negatif, bukan angka, kosong ditolak per baris', () => {
    const issues = issuesOf({
      ...validDto,
      details: [
        { kasgantung_nobukti: 'A', nominal: '0.00' },
        { kasgantung_nobukti: 'B', nominal: '-5' },
        { kasgantung_nobukti: 'C', nominal: '12abc' },
        { kasgantung_nobukti: 'D', nominal: '' },
      ],
    });
    expect(issues).toEqual([
      {
        path: ['details', 0, 'nominal'],
        message: 'NOMINAL HARUS LEBIH DARI 0',
      },
      {
        path: ['details', 1, 'nominal'],
        message: 'NOMINAL TIDAK BOLEH NEGATIF',
      },
      {
        path: ['details', 2, 'nominal'],
        message: 'NOMINAL HARUS ANGKA, MAKSIMAL 16 DIGIT DAN 2 DESIMAL',
      },
      { path: ['details', 3, 'nominal'], message: 'NOMINAL WAJIB DIISI' },
    ]);
  });

  it('kas gantung kembar (beda huruf) & detail kosong ditolak', () => {
    expect(
      issuesOf({
        ...validDto,
        details: [
          { kasgantung_nobukti: 'kg-1', nominal: '1' },
          { nobukti: 'KG-1', nominal: '2' },
        ],
      }),
    ).toEqual([
      {
        path: ['details', 1, 'kasgantung_nobukti'],
        message: 'KAS GANTUNG KG-1 SUDAH ADA DI BARIS 1',
      },
    ]);
    expect(issuesOf({ ...validDto, details: [] })).toEqual([
      {
        path: ['details'],
        message: 'PILIH MINIMAL SATU KAS GANTUNG YANG DIKEMBALIKAN',
      },
    ]);
  });

  it('tanggal & kas/bank wajib', () => {
    expect(
      issuesOf({ ...validDto, tglbukti: '31-02-2026', bank_id: '' }),
    ).toEqual([
      { path: ['tglbukti'], message: 'TGL BUKTI TIDAK VALID (DD-MM-YYYY)' },
      { path: ['bank_id'], message: 'KAS/BANK WAJIB DIISI' },
    ]);
  });

  it('normalizeNominal: teks angka dua desimal tanpa float', () => {
    expect(normalizeNominal('1,250,000.5')).toBe('1250000.50');
    expect(normalizeNominal(7)).toBe('7.00');
    expect(normalizeNominal('007.10')).toBe('7.10');
    expect(normalizeNominal('1.234')).toBeNull();
  });
});

describe('toCents / formatCents', () => {
  it('teks numeric pg -> sen, dan sebaliknya', () => {
    expect(toCents('1500')).toBe(150000n);
    expect(toCents('2.5')).toBe(250n);
    expect(toCents('-0.07')).toBe(-7n);
    expect(toCents(null)).toBe(0n);
    expect(formatCents(123456789n)).toBe('1,234,567.89');
    expect(formatCents(-5n)).toBe('-0.05');
  });
});

describe('PengembaliankasgantungheaderService', () => {
  let service: PengembaliankasgantungheaderService;
  let internals: Internals;
  let detail: {
    create: jest.Mock;
    findAll: jest.Mock;
    deleteByHeader: jest.Mock;
  };
  let penerimaan: { create: jest.Mock; update: jest.Mock; delete: jest.Mock };
  let locks: { forceEdit: jest.Mock };
  let runningNumber: { generateRunningNumber: jest.Mock };
  let utils: { getTime: jest.Mock; hasChanges: jest.Mock };
  let logtrail: { create: jest.Mock };
  let log: string[];

  beforeEach(async () => {
    log = [];
    // autoMocker membuat jest.fn() baru di setiap akses properti, jadi mock
    // yang perlu diperiksa pemanggilannya disediakan sendiri.
    detail = {
      create: jest.fn(() =>
        Promise.resolve({ inserted: 0, updated: 0, deleted: 0 }),
      ),
      findAll: jest.fn(() => Promise.resolve({ data: [] })),
      deleteByHeader: jest.fn(() => {
        log.push('deleteByHeader');
        return Promise.resolve(1);
      }),
    };
    penerimaan = {
      create: jest.fn(() =>
        Promise.resolve({
          newItem: { id: 'P-1', nobukti: 'PNR 0001/XII/2026' },
        }),
      ),
      update: jest.fn(() => Promise.resolve({})),
      delete: jest.fn(() => {
        log.push('penerimaan.delete');
        return Promise.resolve({ status: 200 });
      }),
    };
    locks = { forceEdit: jest.fn() };
    runningNumber = {
      generateRunningNumber: jest.fn(() =>
        Promise.resolve('PKG 0099/XII/2026'),
      ),
    };
    utils = { getTime: jest.fn(() => 'NOW'), hasChanges: jest.fn(() => false) };
    logtrail = { create: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PengembaliankasgantungheaderService,
        { provide: PengembaliankasgantungdetailService, useValue: detail },
        { provide: PenerimaanheaderService, useValue: penerimaan },
        { provide: LocksService, useValue: locks },
        { provide: RunningNumberService, useValue: runningNumber },
        { provide: UtilsService, useValue: utils },
        { provide: LogtrailService, useValue: logtrail },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get(PengembaliankasgantungheaderService);
    internals = service as unknown as Internals;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('resolveOrder', () => {
    it('id referensi diurutkan menurut namanya, kolom asing jatuh ke nobukti', () => {
      expect(internals.resolveOrder('bank_id', 'DESC')).toEqual({
        col: 'bank_text',
        dir: 'desc',
      });
      expect(internals.resolveOrder('coakasmasuk', 'asc').col).toBe(
        'coakasmasuk_text',
      );
      expect(internals.resolveOrder('link', 'asc').col).toBe('nobukti');
      expect(internals.resolveOrder(undefined, undefined)).toEqual({
        col: 'nobukti',
        dir: 'asc',
      });
    });
  });

  describe('applyFilters (SQL)', () => {
    const knex = knexFactory({ client: 'pg' });
    const sqlOf = (filters: Record<string, string>, search?: string) => {
      const qb = knex.from('vpengembaliankasgantungheader as u').select('u.id');
      internals.applyFilters(qb, filters, search);
      return qb.toSQL().toNative();
    };

    it('periode setengah terbuka + bank exact, tanpa setting sesi', () => {
      const { sql, bindings } = sqlOf({
        tglDari: '01-12-2026',
        tglSampai: '31-12-2026',
        bank_id: 'B-1',
      });

      expect(sql).toContain('u.tglbukti >= $1::date');
      expect(sql).toContain('u.tglbukti < $2::date + 1');
      expect(sql).toContain('"u"."bank_id" = $3');
      expect(sql).not.toContain('set_config');
      expect(bindings).toEqual(['2026-12-01', '2026-12-31', 'B-1']);
    });

    it('key di luar whitelist (isreload, link) diabaikan; tanggal & nama referensi', () => {
      const { sql, bindings } = sqlOf({
        isreload: 'true',
        link: '<a',
        tglbukti: '12-2026',
        relasi_text: 'pt',
      });

      expect(sql).not.toContain('isreload');
      expect(sql).not.toContain('"link"');
      expect(sql).toContain(`to_char(u."tglbukti", 'DD-MM-YYYY') ilike $1`);
      expect(sql).toContain('u."relasi_text" ilike $2');
      expect(bindings).toEqual(['%12-2026%', '%pt%']);
    });

    it('search hanya ke kolom yang ada di filters', () => {
      const { sql, bindings } = sqlOf(
        { nobukti: '', penerimaan_nobukti: '', tglDari: '' },
        'pkg',
      );

      expect(sql).toContain(
        '(u."nobukti" ilike $1 or u."penerimaan_nobukti" ilike $2)',
      );
      expect(bindings).toEqual(['%pkg%', '%pkg%']);
    });
  });

  describe('normalisasi payload', () => {
    it('header: tanggal SQL, keterangan kapital, id kosong -> null', () => {
      expect(internals.toHeaderData(validDto)).toEqual({
        tglbukti: '2026-12-16',
        keterangan: 'KEMBALI  KAS',
        relasi_id: null,
        alatbayar_id: null,
        modifiedby: 'ADMIN',
      });
    });

    it('detail: nomor kas gantung dari `nobukti` lookup, nominal baku', () => {
      expect(internals.toDetailInputs(validDto)).toEqual([
        {
          kasgantung_nobukti: 'KG 0001/XII/2026',
          keterangan: 'SISA',
          nominal: '100000.00',
        },
      ]);
    });
  });

  describe('assertSisaCukup', () => {
    const rows: DetailInput[] = [
      { kasgantung_nobukti: 'KG-1', keterangan: null, nominal: '60.00' },
      { kasgantung_nobukti: 'KG-2', keterangan: null, nominal: '10.00' },
    ];

    it('sisa = total - pengembalian bukti lain; melebihi -> 400 di baris itu', async () => {
      const { trx, whereNots } = fakeTrx(
        {},
        {
          kasgantungheader: [{ nobukti: 'KG-1' }, { nobukti: 'KG-2' }],
          'kasgantungdetail as kd': [
            { nobukti: 'KG-1', total: '100.00' },
            { nobukti: 'KG-2', total: '10' },
          ],
          'pengembaliankasgantungdetail as p': [
            { kasgantung_nobukti: 'KG-1', total: '50.5' },
          ],
        },
      );

      const error = await internals
        .assertSisaCukup(rows, 'H-1', trx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(responseOf(error).message).toEqual([
        {
          path: ['details', 0, 'nominal'],
          message: 'NOMINAL KAS GANTUNG KG-1 MELEBIHI SISA (SISA 49.50)',
        },
      ]);
      // Bukti ini sendiri tidak ikut mengurangi sisa saat update.
      expect(whereNots).toEqual([
        {
          table: 'pengembaliankasgantungdetail as p',
          args: ['p.pengembaliankasgantung_id', 'H-1'],
        },
      ]);
    });

    it('kas gantung tidak ada -> 400; create tidak mengecualikan bukti apa pun', async () => {
      const { trx, whereNots } = fakeTrx({}, {});

      const error = await internals
        .assertSisaCukup([rows[1]], null, trx)
        .catch((e: unknown) => e);

      expect(responseOf(error).message).toEqual([
        {
          path: ['details', 0, 'kasgantung_nobukti'],
          message: 'KAS GANTUNG KG-2 TIDAK DITEMUKAN',
        },
      ]);
      expect(whereNots).toEqual([]);
    });

    it('nominal tepat sama dengan sisa lolos', async () => {
      const { trx } = fakeTrx(
        {},
        {
          kasgantungheader: [{ nobukti: 'KG-2' }],
          'kasgantungdetail as kd': [{ nobukti: 'KG-2', total: '10' }],
        },
      );

      await expect(
        internals.assertSisaCukup([rows[1]], null, trx),
      ).resolves.toBeUndefined();
    });
  });

  describe('getFormatPenerimaanGantung', () => {
    it('bank tidak ada / format belum diatur -> 400 di bank_id', async () => {
      const kosong = await internals
        .getFormatPenerimaanGantung('B-1', fakeTrx({}).trx)
        .catch((e: unknown) => e);
      expect(responseOf(kosong).message).toEqual([
        { path: ['bank_id'], message: 'KAS/BANK YANG DIPILIH TIDAK DITEMUKAN' },
      ]);

      const tanpaFormat = await internals
        .getFormatPenerimaanGantung(
          'B-1',
          fakeTrx({ 'bank as b': { coa: '01', formatpenerimaangantung: null } })
            .trx,
        )
        .catch((e: unknown) => e);
      expect(responseOf(tanpaFormat).message).toEqual([
        {
          path: ['bank_id'],
          message: 'FORMAT PENERIMAAN GANTUNG UNTUK BANK INI BELUM DIATUR',
        },
      ]);
    });

    it('memo parameter: MEMO = postingdari, COA = coa kas gantung', async () => {
      const { trx } = fakeTrx({
        'bank as b': {
          coa: '01.01.01',
          formatpenerimaangantung: 'F-1',
          grp: 'PENERIMAAN GANTUNG',
          subgrp: 'KAS',
        },
        parameter: {
          memo_nama: 'PENGEMBALIAN KAS GANTUNG',
          coa_nama: '01.05.01',
        },
      });

      await expect(
        internals.getFormatPenerimaanGantung('B-1', trx),
      ).resolves.toEqual(FORMAT);
    });
  });

  describe('pairPenerimaanDetails', () => {
    it('tautan lama dipertahankan; baris baru dicocokkan menurut isi', async () => {
      const { trx } = fakeTrx(
        {},
        {
          penerimaandetail: [
            { id: 'PD-1', keterangan: 'A', nominal: '100' },
            { id: 'PD-2', keterangan: 'B', nominal: '50.00' },
            { id: 'PD-3', keterangan: 'C', nominal: '50.00' },
          ],
        },
      );

      const ids = await internals.pairPenerimaanDetails(
        [
          { kasgantung_nobukti: 'KG-1', keterangan: 'A', nominal: '100.00' },
          { kasgantung_nobukti: 'KG-2', keterangan: 'C', nominal: '50.00' },
          { kasgantung_nobukti: 'KG-3', keterangan: 'X', nominal: '50.00' },
        ],
        ['PD-1', null, null],
        'P-1',
        trx,
      );

      expect(ids).toEqual(['PD-1', 'PD-3', 'PD-2']);
    });
  });

  describe('existingPenerimaanLinks', () => {
    it('hanya tautan yang rinciannya masih ada di bukti penerimaan', async () => {
      const { trx } = fakeTrx(
        {},
        {
          pengembaliankasgantungdetail: [
            { kasgantung_nobukti: 'KG-1', penerimaandetail_id: 'PD-1' },
            { kasgantung_nobukti: 'KG-2', penerimaandetail_id: 'PD-HILANG' },
          ],
          penerimaandetail: [{ id: 'PD-1' }],
        },
      );

      await expect(
        internals.existingPenerimaanLinks(
          'H-1',
          'P-1',
          [
            { kasgantung_nobukti: 'KG-2', keterangan: null, nominal: '1.00' },
            { kasgantung_nobukti: 'KG-1', keterangan: null, nominal: '1.00' },
            { kasgantung_nobukti: 'KG-9', keterangan: null, nominal: '1.00' },
          ],
          trx,
        ),
      ).resolves.toEqual([null, 'PD-1', null]);
    });
  });

  describe('toHttpError', () => {
    it('HttpException diteruskan; 23505 = 409; 23503 simpan 400 / hapus 409', () => {
      const original = new BadRequestException('x');
      expect(internals.toHttpError(original, 'f', 'simpan')).toBe(original);
      expect(
        internals.toHttpError({ code: '23505' }, 'f', 'simpan'),
      ).toBeInstanceOf(ConflictException);
      expect(
        internals.toHttpError({ code: '23503' }, 'f', 'simpan'),
      ).toBeInstanceOf(BadRequestException);
      expect(
        internals.toHttpError({ code: '23503' }, 'f', 'hapus'),
      ).toBeInstanceOf(ConflictException);
    });

    it('error lain menjadi 500 berpesan fallback (bukan pesan mentah)', () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const err = internals.toHttpError(new Error('boom'), 'GAGAL', 'simpan');
      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect(err.message).toBe('GAGAL');
    });
  });

  describe('create', () => {
    beforeEach(() => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      jest.spyOn(internals, 'buildGridWindow').mockResolvedValue(GRID);
      jest
        .spyOn(internals, 'getFormatPenerimaanGantung')
        .mockResolvedValue(FORMAT);
      jest.spyOn(internals, 'getCabangId').mockResolvedValue('C-1');
      jest.spyOn(internals, 'assertSisaCukup').mockResolvedValue(undefined);
      jest
        .spyOn(internals, 'pairPenerimaanDetails')
        .mockResolvedValue(['PD-1']);
    });

    it('penerimaan dibuat dulu, header menyimpan nomornya, detail tertaut', async () => {
      const { trx, ops } = fakeTrx();

      const result = await service.create(
        { ...validDto, nobukti: 'DARI-BODY', penerimaan_nobukti: 'X' },
        trx,
      );

      expect(runningNumber.generateRunningNumber).toHaveBeenCalledWith(
        trx,
        'PENERIMAAN GANTUNG',
        'KAS',
        'pengembaliankasgantungheader',
        '2026-12-16',
        'C-1',
      );
      expect(penerimaan.create).toHaveBeenCalledWith(
        expect.objectContaining({
          tglbukti: '2026-12-16',
          bank_id: 'B-1',
          // coakasmasuk kosong di form -> coa bank.
          coakasmasuk: '01.01.01',
          postingdari: 'PENGEMBALIAN KAS GANTUNG',
          details: [
            {
              id: '0',
              coa: '01.05.01',
              keterangan: 'SISA',
              nominal: '100000.00',
              pengembaliankasgantung_nobukti: 'PKG 0099/XII/2026',
              modifiedby: 'ADMIN',
            },
          ],
        }),
        trx,
        { withGridPosition: false },
      );

      const insert = ops.find((op) => op.action === 'insert');
      expect(insert?.payload).toMatchObject({
        id: 'id-baru',
        nobukti: 'PKG 0099/XII/2026',
        bank_id: 'B-1',
        coakasmasuk: '01.01.01',
        penerimaan_nobukti: 'PNR 0001/XII/2026',
        statusformat: 'F-1',
        keterangan: 'KEMBALI  KAS',
      });

      expect(internals.pairPenerimaanDetails).toHaveBeenCalledWith(
        expect.any(Array),
        [null],
        'P-1',
        trx,
      );
      expect(detail.create).toHaveBeenCalledWith(
        [
          {
            nobukti: 'PKG 0099/XII/2026',
            kasgantung_nobukti: 'KG 0001/XII/2026',
            keterangan: 'SISA',
            nominal: '100000.00',
            penerimaandetail_id: 'PD-1',
            modifiedby: 'ADMIN',
          },
        ],
        'id-baru',
        trx,
      );
      expect(result).toMatchObject({ newItem: ROW, ...GRID });
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });

    it('sisa tidak cukup -> 400, tidak ada nomor maupun penerimaan', async () => {
      jest
        .spyOn(internals, 'assertSisaCukup')
        .mockRejectedValue(new BadRequestException([]));
      const { trx, ops } = fakeTrx();

      await expect(service.create(validDto, trx)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(runningNumber.generateRunningNumber).not.toHaveBeenCalled();
      expect(penerimaan.create).not.toHaveBeenCalled();
      expect(ops).toEqual([]);
    });

    it('relasi yang dipilih tidak ada -> 400 di relasi_id', async () => {
      const { trx } = fakeTrx();

      const error = await service
        .create({ ...validDto, relasi_id: 'R-X' }, trx)
        .catch((e: unknown) => e);

      expect(responseOf(error).message).toEqual([
        { path: ['relasi_id'], message: 'RELASI YANG DIPILIH TIDAK DITEMUKAN' },
      ]);
    });
  });

  describe('update', () => {
    const existing = {
      nobukti: 'PKG 0001/XII/2026',
      tglbukti: '2026-12-16',
      keterangan: 'KEMBALI  KAS',
      relasi_id: null,
      alatbayar_id: null,
      bank_id: 'B-1',
      coakasmasuk: '01.01.01',
      penerimaan_nobukti: 'PNR 0001/XII/2026',
    };

    beforeEach(() => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      jest.spyOn(internals, 'buildGridWindow').mockResolvedValue(GRID);
      jest
        .spyOn(internals, 'getFormatPenerimaanGantung')
        .mockResolvedValue(FORMAT);
      jest.spyOn(internals, 'assertSisaCukup').mockResolvedValue(undefined);
      jest
        .spyOn(internals, 'existingPenerimaanLinks')
        .mockResolvedValue(['PD-1']);
      jest
        .spyOn(internals, 'pairPenerimaanDetails')
        .mockResolvedValue(['PD-1']);
    });

    it('data tidak ada -> 404', async () => {
      await expect(
        service.update('id-1', validDto, fakeTrx().trx),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(penerimaan.update).not.toHaveBeenCalled();
    });

    it('sedang dikunci pengguna lain -> 409, penerimaan & detail tidak disentuh', async () => {
      const { trx, ops } = fakeTrx({
        pengembaliankasgantungheader: existing,
        locks: { editing_by: 'budi' },
      });

      const error = await service
        .update('id-1', validDto, trx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as Error).message).toContain('BUDI');
      expect(penerimaan.update).not.toHaveBeenCalled();
      expect(detail.create).not.toHaveBeenCalled();
      expect(ops).toEqual([]);
    });

    it('kas/bank & coa tetap nilai tersimpan; penerimaan ikut diperbarui; kunci dilepas', async () => {
      detail.create.mockImplementation(() =>
        Promise.resolve({ inserted: 0, updated: 1, deleted: 0 }),
      );
      const { trx, ops } = fakeTrx({
        pengembaliankasgantungheader: existing,
        penerimaanheader: { id: 'P-1', nobukti: 'PNR 0001/XII/2026' },
      });

      const result = await service.update(
        'id-1',
        {
          ...validDto,
          bank_id: 'B-LAIN',
          coakasmasuk: '09.09',
          nobukti: 'DIUBAH-DI-BODY',
        },
        trx,
      );

      expect(internals.assertSisaCukup).toHaveBeenCalledWith(
        expect.any(Array),
        'id-1',
        trx,
      );
      expect(internals.getFormatPenerimaanGantung).toHaveBeenCalledWith(
        'B-1',
        trx,
      );
      expect(penerimaan.update).toHaveBeenCalledWith(
        'P-1',
        expect.objectContaining({
          bank_id: 'B-1',
          coakasmasuk: '01.01.01',
          penerimaan_nobukti: 'PNR 0001/XII/2026',
          details: [
            expect.objectContaining({
              penerimaandetail_id: 'PD-1',
              coa: '01.05.01',
              nominal: '100000.00',
              pengembaliankasgantung_nobukti: 'PKG 0001/XII/2026',
            }),
          ],
        }),
        trx,
        { withGridPosition: false },
      );

      const [rows, headerId] = detail.create.mock.calls[0] as [
        Array<Record<string, unknown>>,
        string,
      ];
      expect(headerId).toBe('id-1');
      expect(rows[0]).toMatchObject({
        nobukti: 'PKG 0001/XII/2026',
        penerimaandetail_id: 'PD-1',
      });

      const update = ops.find(
        (op) =>
          op.action === 'update' && op.table === 'pengembaliankasgantungheader',
      );
      expect(update?.where).toEqual([['id', 'id-1']]);
      expect(update?.payload).not.toHaveProperty('bank_id');
      expect(update?.payload).not.toHaveProperty('coakasmasuk');
      expect(update?.payload).not.toHaveProperty('nobukti');

      const lepasKunci = ops.find(
        (op) => op.action === 'delete' && op.table === 'locks',
      );
      expect(lepasKunci?.where).toEqual([
        {
          table: 'pengembaliankasgantungheader',
          tableid: 'id-1',
          editing_by: 'ADMIN',
        },
      ]);
      expect(result).toMatchObject({ updatedItem: ROW, ...GRID });
    });

    it('tanpa perubahan header maupun detail: header tidak di-update', async () => {
      const { trx, ops } = fakeTrx({
        pengembaliankasgantungheader: existing,
        penerimaanheader: { id: 'P-1', nobukti: 'PNR 0001/XII/2026' },
      });

      await service.update('id-1', validDto, trx);

      expect(
        ops.some(
          (op) =>
            op.action === 'update' &&
            op.table === 'pengembaliankasgantungheader',
        ),
      ).toBe(false);
    });
  });

  describe('delete', () => {
    it('data tidak ada -> 404 (bukan 200)', async () => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(undefined);

      await expect(
        service.delete('id-1', fakeTrx().trx, 'ADMIN'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sedang dikunci pengguna lain -> 409, tidak menghapus', async () => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      const { trx, ops } = fakeTrx({ locks: { editing_by: 'budi' } });

      await expect(service.delete('id-1', trx, 'ADMIN')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(detail.deleteByHeader).not.toHaveBeenCalled();
      expect(penerimaan.delete).not.toHaveBeenCalled();
      expect(ops).toEqual([]);
    });

    it('urutan: detail -> header -> penerimaan (beserta jurnal) -> kunci', async () => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      const { trx } = fakeTrx({ penerimaanheader: { id: 'P-1' } }, {}, log);

      const result = await service.delete('id-1', trx, 'ADMIN');

      expect(log).toEqual([
        'deleteByHeader',
        'delete:pengembaliankasgantungheader',
        'penerimaan.delete',
        'delete:locks',
      ]);
      expect(penerimaan.delete).toHaveBeenCalledWith('P-1', trx, 'ADMIN');
      expect(result.deletedData).toBe(ROW);
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('checkValidasi', () => {
    it('data tidak ada -> failed', async () => {
      await expect(
        service.checkValidasi('EDIT', 'id-1', 'ADMIN', fakeTrx().trx),
      ).resolves.toMatchObject({ status: 'failed' });
      expect(locks.forceEdit).not.toHaveBeenCalled();
    });

    it('EDIT mengambil kunci lewat forceEdit dengan id uuid (string)', async () => {
      locks.forceEdit.mockImplementation(() =>
        Promise.resolve({ status: 'success', message: 'ok' }),
      );
      const { trx } = fakeTrx({ pengembaliankasgantungheader: { id: 'id-1' } });

      await expect(
        service.checkValidasi('EDIT', 'id-1', 'ADMIN', trx),
      ).resolves.toEqual({ status: 'success', message: 'ok' });
      expect(locks.forceEdit).toHaveBeenCalledWith(
        'pengembaliankasgantungheader',
        'id-1',
        'ADMIN',
        trx,
      );
    });

    it('DELETE ditolak bila dikunci pengguna lain', async () => {
      const { trx } = fakeTrx({
        pengembaliankasgantungheader: { id: 'id-1' },
        locks: { editing_by: 'budi' },
      });

      await expect(
        service.checkValidasi('DELETE', 'id-1', 'ADMIN', trx),
      ).resolves.toEqual({
        status: 'failed',
        message: 'DATA SEDANG DIEDIT OLEH BUDI.',
      });
    });
  });

  it('loadReportData: datasource data + detail, nominal angka, terbilang dari sen', async () => {
    const detailRow = {
      id: 'd-1',
      pengembaliankasgantung_id: 'id-1',
      nobukti: ROW.nobukti,
      kasgantung_nobukti: 'KG-1',
      keterangan: 'A',
      nominal: '0.10',
      penerimaandetail_id: null,
      kasgantung_keterangan: null,
      kasgantung_tglbukti: null,
      info: null,
      modifiedby: 'ADMIN',
      created_at: null,
      updated_at: null,
      link: null,
    };
    jest.spyOn(service, 'findOne').mockResolvedValue({
      data: ROW,
      details: [detailRow, { ...detailRow, id: 'd-2', nominal: '0.20' }],
    });

    const result = await service.loadReportData(
      'id-1',
      { username: 'admin' },
      {} as Knex,
    );

    expect(result.data).toEqual([
      expect.objectContaining({
        nobukti: ROW.nobukti,
        relasi_nama: 'PT A',
        bank_nama: 'KAS',
        judullaporan: 'LAPORAN PENGEMBALIAN KAS GANTUNG',
        usercetak: 'admin',
        terbilang: numberToTerbilang(0.3),
      }),
    ]);
    expect(result.detail.map((row) => row.nominal)).toEqual([0.1, 0.2]);
  });

  it('export per bukti: baris TOTAL menjumlah kolom NOMINAL', () => {
    const { headers, totalRow } = service.buildExportBuktiSheet({
      nobukti: 'PKG',
      tglbukti: null,
      keterangan: null,
      penerimaan_nobukti: null,
      relasi_text: null,
      bank_text: null,
      coakasmasuk_text: null,
    });
    expect(totalRow?.sumColumns.map((i) => headers[i])).toEqual(['NOMINAL']);
  });
});
