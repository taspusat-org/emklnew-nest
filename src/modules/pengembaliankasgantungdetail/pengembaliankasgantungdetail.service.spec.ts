import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import knexFactory, { Knex } from 'knex';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { autoMocker } from 'src/test/automock';
import { UtilsService } from 'src/utils/utils.service';
import {
  PengembalianKasGantungDetailPayload,
  PengembaliankasgantungdetailService,
} from './pengembaliankasgantungdetail.service';

// withUuidV7 membaca kode cabang & get_uuid_v7() dari DB; di sini cukup id palsu.
jest.mock('src/utils/utils.service', () => {
  const actual = jest.requireActual<Record<string, unknown>>(
    'src/utils/utils.service',
  );
  return {
    ...actual,
    withUuidV7: (_trx: unknown, rows: Record<string, unknown>[]) =>
      Promise.resolve(rows.map((row, i) => ({ ...row, id: `baru-${i + 1}` }))),
  };
});

type Op = {
  table: string;
  action: 'delete' | 'update' | 'insert';
  where: unknown[];
  whereIn?: unknown[];
  payload?: unknown;
};

/**
 * Transaksi palsu untuk create/deleteByHeader. Mencatat setiap delete/update/
 * insert beserta kondisi where-nya; `select('*')` mengembalikan `existing`.
 */
function fakeTrx(existing: Record<string, unknown>[]) {
  const ops: Op[] = [];
  const trx = (table: string) => {
    const where: unknown[] = [];
    let whereIn: unknown[] | undefined;
    const builder = {
      where: (...args: unknown[]) => {
        where.push(args.length === 1 ? args[0] : args);
        return builder;
      },
      whereIn: (...args: unknown[]) => {
        whereIn = args;
        return builder;
      },
      select: () => Promise.resolve(existing),
      delete: () => {
        ops.push({ table, action: 'delete', where, whereIn });
        return Promise.resolve(1);
      },
      update: (payload: unknown) => {
        ops.push({ table, action: 'update', where, payload });
        return Promise.resolve(1);
      },
      insert: (payload: unknown) => {
        ops.push({ table, action: 'insert', where, payload });
        return { returning: () => Promise.resolve(payload) };
      },
    };
    return builder;
  };
  return { trx: trx as unknown as Knex.Transaction, ops };
}

/** Knex palsu untuk findAll: count lewat `.first()`, data di-await langsung. */
function fakeDb(total: number, rows: Array<{ id: string }>) {
  const limitCalls: number[] = [];
  const whereCalls: unknown[][] = [];
  const builder = {
    count: () => builder,
    select: () => builder,
    modify: () => builder,
    where: (...args: unknown[]) => {
      whereCalls.push(args);
      return builder;
    },
    first: () => Promise.resolve({ total }),
    offset: () => builder,
    limit: (n: number) => {
      limitCalls.push(n);
      return builder;
    },
    then: (
      resolve: (v: unknown) => unknown,
      reject?: (e: unknown) => unknown,
    ) => Promise.resolve(rows).then(resolve, reject),
  };
  const db = { from: jest.fn(() => builder), raw: (sql: string) => sql };
  return {
    db: db as unknown as Knex & { from: jest.Mock },
    limitCalls,
    whereCalls,
  };
}

type Internals = {
  applyFilters: (
    qb: Knex.QueryBuilder,
    filters?: Record<string, string>,
    search?: string,
  ) => void;
  applyOrder: (
    qb: Knex.QueryBuilder,
    sortBy?: string,
    sortDirection?: string,
  ) => void;
};

const row = (
  kasgantung: string,
  nominal: string,
  keterangan: string | null = 'KEMBALI',
): PengembalianKasGantungDetailPayload => ({
  nobukti: 'PKG 0001/XII/2026',
  kasgantung_nobukti: kasgantung,
  keterangan,
  nominal,
  penerimaandetail_id: `PD-${kasgantung}`,
  modifiedby: 'ADMIN',
});

describe('PengembaliankasgantungdetailService', () => {
  let service: PengembaliankasgantungdetailService;
  let internals: Internals;
  let logtrail: { create: jest.Mock };

  beforeEach(async () => {
    logtrail = { create: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PengembaliankasgantungdetailService,
        { provide: LogtrailService, useValue: logtrail },
        { provide: UtilsService, useValue: { getTime: () => 'NOW' } },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get(PengembaliankasgantungdetailService);
    internals = service as unknown as Internals;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('tanpa nobukti: hasil kosong lengkap, tanpa query', async () => {
      const { db } = fakeDb(0, []);

      const result = await service.findAll(
        '  ',
        { pagination: { page: 1, limit: 10 } },
        db,
      );

      expect(result).toEqual({
        data: [],
        type: 'local',
        total: 0,
        pagination: {
          currentPage: 1,
          totalPages: 0,
          totalItems: 0,
          itemsPerPage: 10,
        },
      });
      expect(db.from).not.toHaveBeenCalled();
    });

    it('dibatasi satu bukti (exact), limit halaman dipakai', async () => {
      const { db, limitCalls, whereCalls } = fakeDb(12, [{ id: '1' }]);

      const result = await service.findAll(
        'PKG 0001/XII/2026',
        { pagination: { page: 1, limit: 10 } },
        db,
      );

      expect(whereCalls).toContainEqual(['u.nobukti', 'PKG 0001/XII/2026']);
      expect(limitCalls).toEqual([10]);
      expect(result.pagination.totalPages).toBe(2);
    });
  });

  describe('applyFilters & applyOrder (SQL)', () => {
    const knex = knexFactory({ client: 'pg' });
    const sqlOf = (
      filters: Record<string, string>,
      search?: string,
      sortBy?: string,
    ) => {
      const qb = knex.from('vpengembaliankasgantungdetail as u').select('u.id');
      internals.applyFilters(qb, filters, search);
      internals.applyOrder(qb, sortBy, 'asc');
      return qb.toSQL().toNative();
    };

    it('nobukti & key asing bukan filter kolom; nominal tanpa koma; tanggal kas gantung', () => {
      const { sql, bindings } = sqlOf({
        nobukti: 'PKG',
        isreload: 'true',
        nominal: '1,250',
        kasgantung_tglbukti: '12-2026',
      });

      expect(sql).not.toContain('"nobukti" ilike');
      expect(sql).not.toContain('isreload');
      expect(sql).toContain('u."nominal"::text ilike $1');
      expect(sql).toContain(
        `to_char(u."kasgantung_tglbukti", 'DD-MM-YYYY') ilike $2`,
      );
      expect(bindings).toEqual(['%1250%', '%12-2026%']);
    });

    it('sort tidak dikenal jatuh ke created_at; id penutup urutan', () => {
      expect(sqlOf({}, undefined, 'link; drop').sql).toContain(
        'order by "u"."created_at" asc, "u"."id" asc',
      );
      expect(sqlOf({}, undefined, 'nobukti').sql).toContain(
        'order by "u"."nobukti" asc, "u"."created_at" asc, "u"."id" asc',
      );
    });
  });

  describe('create (sinkron per kas gantung)', () => {
    it('update baris berubah, hapus yang hilang, insert yang baru', async () => {
      const { trx, ops } = fakeTrx([
        {
          id: 'D-1',
          kasgantung_nobukti: 'KG-1',
          nominal: '100',
          keterangan: 'KEMBALI',
          nobukti: 'PKG 0001/XII/2026',
          penerimaandetail_id: 'PD-KG-1',
        },
        {
          id: 'D-2',
          kasgantung_nobukti: 'KG-2',
          nominal: '50.00',
          keterangan: 'KEMBALI',
          nobukti: 'PKG 0001/XII/2026',
          penerimaandetail_id: 'PD-KG-2',
        },
      ]);

      const result = await service.create(
        [row('KG-1', '150.00'), row('KG-3', '75.00')],
        'H-1',
        trx,
      );

      expect(result).toEqual({ inserted: 1, updated: 1, deleted: 1 });
      const hapus = ops.find((op) => op.action === 'delete');
      expect(hapus?.whereIn).toEqual(['id', ['D-2']]);
      const ubah = ops.find((op) => op.action === 'update');
      expect(ubah?.where).toEqual([
        { id: 'D-1', pengembaliankasgantung_id: 'H-1' },
      ]);
      expect(ubah?.payload).toMatchObject({
        nominal: '150.00',
        updated_at: 'NOW',
      });
      const tambah = ops.find((op) => op.action === 'insert');
      expect(tambah?.payload).toEqual([
        expect.objectContaining({
          id: 'baru-1',
          kasgantung_nobukti: 'KG-3',
          pengembaliankasgantung_id: 'H-1',
          nominal: '75.00',
        }),
      ]);
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });

    it('nominal numeric pg (100) sama dengan 100.00: tidak di-update, tanpa logtrail', async () => {
      const { trx, ops } = fakeTrx([
        {
          id: 'D-1',
          kasgantung_nobukti: 'KG-1',
          nominal: '100',
          keterangan: 'KEMBALI',
          nobukti: 'PKG 0001/XII/2026',
          penerimaandetail_id: 'PD-KG-1',
          modifiedby: 'BUDI',
        },
      ]);

      const result = await service.create([row('KG-1', '100.00')], 'H-1', trx);

      expect(result).toEqual({ inserted: 0, updated: 0, deleted: 0 });
      expect(ops).toEqual([]);
      expect(logtrail.create).not.toHaveBeenCalled();
    });
  });

  it('deleteByHeader: hapus semua detail header + logtrail', async () => {
    const { trx, ops } = fakeTrx([{ id: 'D-1' }, { id: 'D-2' }]);

    await expect(
      service.deleteByHeader('H-1', 'PKG 0001/XII/2026', 'ADMIN', trx),
    ).resolves.toBe(2);
    expect(ops).toEqual([
      expect.objectContaining({
        action: 'delete',
        where: [['pengembaliankasgantung_id', 'H-1']],
      }),
    ]);
    expect(logtrail.create).toHaveBeenCalledWith(
      expect.objectContaining({
        aksi: 'DELETE',
        nobuktitrans: 'PKG 0001/XII/2026',
      }),
      trx,
    );
  });
});
