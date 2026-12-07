import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import knexFactory, { Knex } from 'knex';
import { autoMocker } from 'src/test/automock';
import {
  formatNominalText,
  TarifbiayaemklService,
} from './tarifbiayaemkl.service';

/**
 * Knex palsu untuk findAll: query count berakhir di `.first()`, query data
 * di-await langsung. Callback `.modify()` (filter/sort) tidak dijalankan
 * karena yang diuji di sini hanya keputusan limit/offset.
 */
function fakeDb(total: number, rows: Array<{ id: string }>) {
  const limitCalls: number[] = [];
  const offsetCalls: number[] = [];
  const builder = {
    count: () => builder,
    select: () => builder,
    modify: () => builder,
    first: () => Promise.resolve({ total }),
    offset: (n: number) => {
      offsetCalls.push(n);
      return builder;
    },
    limit: (n: number) => {
      limitCalls.push(n);
      return builder;
    },
    then: (
      resolve: (v: unknown) => unknown,
      reject?: (e: unknown) => unknown,
    ) => Promise.resolve(rows).then(resolve, reject),
  };
  const db = { from: () => builder, raw: (sql: string) => sql };
  return { db: db as unknown as Knex, limitCalls, offsetCalls };
}

/** Knex palsu untuk cek kombinasi: mencatat where/whereNot, `first` = `found`. */
function fakeLookupDb(found: unknown) {
  const calls: { where?: unknown; whereNot?: unknown[] } = {};
  const builder = {
    where: (cond: unknown) => {
      calls.where = cond;
      return builder;
    },
    whereNot: (...args: unknown[]) => {
      calls.whereNot = args;
      return builder;
    },
    first: () => Promise.resolve(found),
  };
  const db = (() => builder) as unknown as Knex;
  return { db, calls };
}

const makeRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: String(i + 1) }));

/** Akses method privat tanpa `any`. */
type Internals = {
  source: () => string;
  resolveOrder: (
    sortBy?: string,
    sortDirection?: string,
  ) => { col: string; dir: 'asc' | 'desc' };
  toData: (dto: Record<string, unknown>) => Record<string, unknown>;
  toHttpError: (
    error: unknown,
    fallback: string,
    aksi: 'simpan' | 'hapus',
  ) => Error;
  assertKombinasiUnik: (
    data: Record<string, unknown>,
    db: Knex,
    excludeId?: string,
  ) => Promise<void>;
  applyFilters: (
    qb: Knex.QueryBuilder,
    filters?: Record<string, string>,
    search?: string,
  ) => void;
};

const validDto = {
  biayaemkl_id: ' 02-BIAYA ',
  pelayaran_id: '02-PEL',
  container_id: '02-CON',
  tujuankapal_id: '02-TUJ',
  tglberlaku: '01-02-2027',
  nominal: '1,250,000.50',
  keterangan: '  tarif baru ',
  statusaktif: '02-AKTIF',
  modifiedby: 'ADMIN',
};

describe('TarifbiayaemklService', () => {
  let service: TarifbiayaemklService;
  let internals: Internals;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TarifbiayaemklService],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get<TarifbiayaemklService>(TarifbiayaemklService);
    internals = service as unknown as Internals;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    beforeEach(() => {
      // source() menunjuk view vtarifbiayaemkl; tidak relevan untuk db palsu.
      jest.spyOn(internals, 'source').mockReturnValue('u');
    });

    it('lookup (total <= 500) mengembalikan semua baris walau limit dikirim', async () => {
      const { db, limitCalls, offsetCalls } = fakeDb(12, makeRows(12));

      const result = await service.findAll(
        { pagination: { page: 1, limit: 10 }, isLookUp: true },
        db,
      );

      expect(limitCalls).toEqual([]);
      expect(offsetCalls).toEqual([]);
      expect(result.type).toBe('local');
      expect(result.data).toHaveLength(12);
      expect(result.pagination.totalPages).toBe(1);
    });

    it('lookup dengan total > 500 pindah ke mode json tanpa data', async () => {
      const { db, limitCalls } = fakeDb(501, []);

      const result = await service.findAll(
        { pagination: { page: 1, limit: 10 }, isLookUp: true },
        db,
      );

      expect(result.type).toBe('json');
      expect(result.data).toEqual([]);
      expect(limitCalls).toEqual([]);
    });

    it('grid (bukan lookup) tetap memakai limit dan offset halaman', async () => {
      const { db, limitCalls, offsetCalls } = fakeDb(12, makeRows(2));

      const result = await service.findAll(
        { pagination: { page: 2, limit: 10 }, isLookUp: false },
        db,
      );

      expect(limitCalls).toEqual([10]);
      expect(offsetCalls).toEqual([10]);
      expect(result.pagination.totalPages).toBe(2);
    });
  });

  describe('resolveOrder', () => {
    it('sort default "biayaemkl_id" diurutkan menurut nama biaya EMKL', () => {
      expect(internals.resolveOrder('biayaemkl_id', 'asc')).toEqual({
        col: 'biayaemkl_text',
        dir: 'asc',
      });
      expect(internals.resolveOrder(undefined, undefined)).toEqual({
        col: 'biayaemkl_text',
        dir: 'asc',
      });
    });

    it('id/status dipetakan ke teks, kolom tak dikenal jatuh ke default', () => {
      expect(internals.resolveOrder('container_id', 'DESC')).toEqual({
        col: 'container_text',
        dir: 'desc',
      });
      expect(internals.resolveOrder('statusaktif', 'asc').col).toBe(
        'statusaktif_text',
      );
      expect(internals.resolveOrder('tglberlaku', 'asc').col).toBe(
        'tglberlaku',
      );
      expect(internals.resolveOrder('nominal; drop', 'asc').col).toBe(
        'biayaemkl_text',
      );
    });
  });

  describe('toData', () => {
    it('mengonversi tanggal, nominal, dan keterangan tanpa mengubah id', () => {
      expect(internals.toData(validDto)).toEqual({
        biayaemkl_id: '02-BIAYA',
        pelayaran_id: '02-PEL',
        container_id: '02-CON',
        tujuankapal_id: '02-TUJ',
        tglberlaku: '2027-02-01',
        nominal: '1250000.50',
        keterangan: 'TARIF BARU',
        statusaktif: '02-AKTIF',
        modifiedby: 'ADMIN',
      });
    });

    it('keterangan kosong disimpan sebagai NULL', () => {
      expect(
        internals.toData({ ...validDto, keterangan: '  ' }).keterangan,
      ).toBe(null);
      expect(
        internals.toData({ ...validDto, keterangan: undefined }).keterangan,
      ).toBe(null);
    });
  });

  describe('assertKombinasiUnik', () => {
    const data = {
      biayaemkl_id: 'B',
      pelayaran_id: 'P',
      container_id: 'C',
      tujuankapal_id: 'T',
      tglberlaku: '2027-02-01',
    };

    it('menolak kombinasi lima kolom yang sudah ada', async () => {
      const { db, calls } = fakeLookupDb({ id: 'lain' });

      await expect(
        internals.assertKombinasiUnik(data, db, 'ini'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(calls.where).toEqual(data);
      expect(calls.whereNot).toEqual(['id', 'ini']);
    });

    it('lolos bila kombinasi belum ada', async () => {
      const { db, calls } = fakeLookupDb(undefined);

      await expect(
        internals.assertKombinasiUnik(data, db),
      ).resolves.toBeUndefined();
      expect(calls.whereNot).toBeUndefined();
    });
  });

  describe('toHttpError', () => {
    const responseOf = (e: Error) =>
      (e as BadRequestException).getResponse() as { message: unknown };

    it('23505 = kombinasi kembar, dikirim sebagai pesan biasa (alert)', () => {
      const err = internals.toHttpError({ code: '23505' }, 'x', 'simpan');
      expect(err).toBeInstanceOf(BadRequestException);
      expect(typeof responseOf(err).message).toBe('string');
    });

    it('23503 saat simpan dipetakan ke field menurut nama constraint', () => {
      const err = internals.toHttpError(
        { code: '23503', constraint: 'fk_tarifbiayaemkl_tujuankapal' },
        'x',
        'simpan',
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(responseOf(err).message).toEqual([
        {
          path: ['tujuankapal_id'],
          message: 'TUJUAN KAPAL YANG DIPILIH TIDAK DITEMUKAN',
        },
      ]);
    });

    it('23503 saat hapus = masih dipakai (409)', () => {
      expect(
        internals.toHttpError({ code: '23503' }, 'x', 'hapus'),
      ).toBeInstanceOf(ConflictException);
    });

    it('23514 (check nominal) dipetakan ke field nominal', () => {
      const err = internals.toHttpError({ code: '23514' }, 'x', 'simpan');
      expect(responseOf(err).message).toEqual([
        { path: ['nominal'], message: 'NOMINAL TIDAK BOLEH NEGATIF' },
      ]);
    });

    it('error lain menjadi 500 berpesan fallback', () => {
      const err = internals.toHttpError(new Error('boom'), 'GAGAL', 'simpan');
      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect(err.message).toBe('GAGAL');
    });
  });

  describe('formatNominalText (laporan PDF)', () => {
    it.each([
      ['1250000.50', '1,250,000.50'],
      ['1250000.5', '1,250,000.50'],
      ['0.00', '0.00'],
      ['999.00', '999.00'],
      ['-12500.00', '-12,500.00'],
      ['9999999999999999.99', '9,999,999,999,999,999.99'],
    ])('%p -> %p', (input, expected) => {
      expect(formatNominalText(input)).toBe(expected);
    });

    it('null tetap null', () => {
      expect(formatNominalText(null)).toBeNull();
    });
  });

  describe('applyFilters (SQL)', () => {
    // Knex pg tanpa koneksi: hanya membangun SQL.
    const knex = knexFactory({ client: 'pg' });

    const sqlOf = (filters: Record<string, string>, search?: string) => {
      const qb = knex.from('vtarifbiayaemkl as u').select('u.id');
      internals.applyFilters(qb, filters, search);
      return qb.toSQL().toNative();
    };

    it('filter per kolom: teks, tanggal, angka, status', () => {
      const { sql, bindings } = sqlOf({
        biayaemkl_text: 'thc',
        tglberlaku: '02-2027',
        nominal: '1,250',
        statusaktif: '02-AKTIF',
        kolom_asing: 'x',
      });

      expect(sql).toContain('u."biayaemkl_text" ilike $1');
      expect(sql).toContain(`to_char(u."tglberlaku", 'DD-MM-YYYY') ilike $2`);
      expect(sql).toContain('u."nominal"::text ilike $3');
      expect(sql).toContain('"u"."statusaktif" = $4');
      expect(sql).not.toContain('kolom_asing');
      expect(bindings).toEqual(['%thc%', '%02-2027%', '%1250%', '02-AKTIF']);
    });

    it('search global hanya ke kolom yang ada di filters, status lewat teksnya', () => {
      const { sql, bindings } = sqlOf(
        { pelayaran_text: '', statusaktif: '' },
        'meratus',
      );

      expect(sql).toContain(
        '(u."pelayaran_text" ilike $1 or u."statusaktif_text" ilike $2)',
      );
      expect(bindings).toEqual(['%meratus%', '%meratus%']);
    });
  });
});
