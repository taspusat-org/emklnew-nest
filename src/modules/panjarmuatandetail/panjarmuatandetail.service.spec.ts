import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import knexFactory, { Knex } from 'knex';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { autoMocker } from 'src/test/automock';
import {
  PanjarDetailPayload,
  PanjarmuatandetailService,
} from './panjarmuatandetail.service';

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
 * insert beserta kondisi where-nya; `select('*')` mengembalikan `existing`,
 * `pluck('nobukti')` di orderanmuatan mengembalikan `orderan`.
 */
function fakeTrx(existing: Record<string, unknown>[], orderan: string[]) {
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
      pluck: () => Promise.resolve(orderan),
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
  const offsetCalls: number[] = [];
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
  const from = jest.fn(() => builder);
  const db = { from, raw: (sql: string) => sql };
  return {
    db: db as unknown as Knex,
    from,
    limitCalls,
    offsetCalls,
    whereCalls,
  };
}

type Internals = {
  source: () => string;
  applyFilters: (
    qb: Knex.QueryBuilder,
    filters?: Record<string, string>,
    search?: string,
  ) => void;
};

const HEADER = 'H-1';

const tersimpan = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  panjar_id: HEADER,
  nobukti: 'EPM 0001/XII/2026',
  orderanmuatan_nobukti: `ORD-${id}`,
  estimasi: '100',
  nominal: '222',
  keterangan: null,
  modifiedby: 'BUDI',
  ...overrides,
});

const payload = (
  overrides: Partial<PanjarDetailPayload> = {},
): PanjarDetailPayload => ({
  nobukti: 'EPM 0001/XII/2026',
  orderanmuatan_nobukti: 'ORD-a',
  estimasi: '100.00',
  nominal: '222.00',
  keterangan: '',
  modifiedby: 'ADMIN',
  ...overrides,
});

describe('PanjarmuatandetailService', () => {
  let service: PanjarmuatandetailService;
  let internals: Internals;
  let logtrail: { create: jest.Mock };

  beforeEach(async () => {
    // autoMocker membuat jest.fn() baru di setiap akses properti, jadi mock
    // yang perlu diperiksa pemanggilannya disediakan sendiri.
    logtrail = { create: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PanjarmuatandetailService,
        { provide: LogtrailService, useValue: logtrail },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get<PanjarmuatandetailService>(PanjarmuatandetailService);
    internals = service as unknown as Internals;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    beforeEach(() => {
      jest.spyOn(internals, 'source').mockReturnValue('u');
    });

    it('tanpa panjar_id: data kosong + pagination lengkap, tanpa query', async () => {
      const { db, from } = fakeDb(0, []);

      const result = await service.findAll(
        undefined,
        { pagination: { page: 1, limit: 30 } },
        db,
      );

      expect(from).not.toHaveBeenCalled();
      expect(result).toEqual({
        data: [],
        type: 'local',
        total: 0,
        pagination: {
          currentPage: 1,
          totalPages: 0,
          totalItems: 0,
          itemsPerPage: 30,
        },
      });
    });

    it('header tanpa rincian tetap mengembalikan pagination', async () => {
      const { db } = fakeDb(0, []);

      const result = await service.findAll(
        HEADER,
        { pagination: { page: 1, limit: 30 } },
        db,
      );

      expect(result.data).toEqual([]);
      expect(result.pagination).toEqual({
        currentPage: 1,
        totalPages: 0,
        totalItems: 0,
        itemsPerPage: 30,
      });
    });

    it('limit 0 = semua rincian, difilter panjar_id (form edit)', async () => {
      const rows = [{ id: '1' }, { id: '2' }, { id: '3' }];
      const { db, limitCalls, whereCalls } = fakeDb(3, rows);

      const result = await service.findAll(
        HEADER,
        { pagination: { page: 1, limit: 0 } },
        db,
      );

      expect(limitCalls).toEqual([]);
      expect(whereCalls).toContainEqual(['u.panjar_id', HEADER]);
      expect(result.data).toHaveLength(3);
      expect(result.pagination.totalPages).toBe(1);
    });

    it('grid detail memakai limit & offset halaman', async () => {
      const { db, limitCalls, offsetCalls } = fakeDb(45, [{ id: '1' }]);

      const result = await service.findAll(
        HEADER,
        { pagination: { page: 2, limit: 30 } },
        db,
      );

      expect(limitCalls).toEqual([30]);
      expect(offsetCalls).toEqual([30]);
      expect(result.pagination.totalPages).toBe(2);
    });
  });

  describe('applyFilters (SQL)', () => {
    const knex = knexFactory({ client: 'pg' });
    const sqlOf = (filters: Record<string, string>, search?: string) => {
      const qb = knex.from('vpanjarmuatandetail as u').select('u.id');
      internals.applyFilters(qb, filters, search);
      return qb.toSQL().toNative();
    };

    it('angka dicari tanpa pemisah ribuan, key asing diabaikan', () => {
      const { sql, bindings } = sqlOf({
        nominal: '1,250',
        orderanmuatan_nobukti: 'XI/MKT',
        panjar_id: 'x',
      });

      expect(sql).toContain('u."nominal"::text ilike $1');
      expect(sql).toContain('u."orderanmuatan_nobukti" ilike $2');
      expect(sql).not.toContain('panjar_id');
      expect(bindings).toEqual(['%1250%', '%XI/MKT%']);
    });
  });

  describe('create (sinkron detail)', () => {
    it('update yang berubah, hapus yang tidak dikirim, insert yang baru', async () => {
      const { trx, ops } = fakeTrx(
        [tersimpan('a'), tersimpan('b')],
        ['ORD-a', 'ORD-baru', 'ORD-asing'],
      );

      const result = await service.create(
        [
          payload({ id: 'a', nominal: '1,250,000.50', keterangan: ' revisi ' }),
          payload({ orderanmuatan_nobukti: 'ORD-baru' }),
          // id milik header lain: tidak boleh menulis ke baris itu.
          payload({
            id: 'milik-header-lain',
            orderanmuatan_nobukti: 'ORD-asing',
          }),
        ],
        HEADER,
        trx,
      );

      expect(result).toEqual({ inserted: 2, updated: 1, deleted: 1 });

      const del = ops.find((op) => op.action === 'delete');
      expect(del?.where).toContainEqual(['panjar_id', HEADER]);
      expect(del?.whereIn).toEqual(['id', ['b']]);

      const upd = ops.filter((op) => op.action === 'update');
      expect(upd).toHaveLength(1);
      expect(upd[0].where).toContainEqual({ id: 'a', panjar_id: HEADER });
      expect(upd[0].payload).toMatchObject({
        nominal: '1250000.50',
        keterangan: 'REVISI',
      });

      const ins = ops.find((op) => op.action === 'insert');
      const rows = ins?.payload as Record<string, unknown>[];
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.id)).toEqual(['baru-1', 'baru-2']);
      rows.forEach((row) => expect(row.panjar_id).toBe(HEADER));
      expect(rows.map((r) => r.orderanmuatan_nobukti)).toEqual([
        'ORD-baru',
        'ORD-asing',
      ]);

      expect(logtrail.create).toHaveBeenCalledTimes(1);
      const [log] = logtrail.create.mock.calls[0] as [{ datajson: string }];
      const aksi = (JSON.parse(log.datajson) as { aksi: string }[]).map(
        (r) => r.aksi,
      );
      expect(aksi).toEqual(['CREATE', 'CREATE', 'UPDATE', 'DELETE']);
    });

    it('angka tersimpan "222" vs form "222.00" bukan perubahan', async () => {
      const { trx, ops } = fakeTrx([tersimpan('a')], ['ORD-a']);

      const result = await service.create(
        [payload({ id: 'a', estimasi: '100.00', nominal: '222.00' })],
        HEADER,
        trx,
      );

      expect(result).toEqual({ inserted: 0, updated: 0, deleted: 0 });
      expect(ops).toEqual([]);
      expect(logtrail.create).not.toHaveBeenCalled();
    });

    it('detail kosong menghapus semua rincian header ini', async () => {
      const { trx, ops } = fakeTrx([tersimpan('a'), tersimpan('b')], []);

      const result = await service.create([], HEADER, trx);

      expect(result).toEqual({ inserted: 0, updated: 0, deleted: 2 });
      expect(ops).toHaveLength(1);
      expect(ops[0].whereIn).toEqual(['id', ['a', 'b']]);
    });

    it('orderan yang tidak ada -> 400 di baris itu, tidak menulis apa pun', async () => {
      const { trx, ops } = fakeTrx([], ['ORD-a']);

      const error = await service
        .create(
          [payload(), payload({ orderanmuatan_nobukti: 'ORD-hilang' })],
          HEADER,
          trx,
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: [
          {
            path: ['details', 1, 'orderanmuatan_nobukti'],
            message: 'ORDERAN MUATAN ORD-hilang TIDAK DITEMUKAN',
          },
        ],
      });
      expect(ops).toEqual([]);
    });

    it('angka tidak valid -> 400 dengan path details.N.field', async () => {
      const { trx } = fakeTrx([], ['ORD-a']);

      const error = await service
        .create([payload({ nominal: '12abc' })], HEADER, trx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: [
          { path: ['details', 0, 'nominal'], message: 'NOMINAL HARUS ANGKA' },
        ],
      });
    });
  });

  describe('deleteByHeader', () => {
    it('menghapus semua rincian header & mencatat logtrail', async () => {
      const { trx, ops } = fakeTrx([tersimpan('a'), tersimpan('b')], []);

      await expect(
        service.deleteByHeader(HEADER, 'EPM 0001/XII/2026', 'ADMIN', trx),
      ).resolves.toBe(2);
      expect(ops).toEqual([
        {
          table: 'panjarmuatandetail',
          action: 'delete',
          where: [['panjar_id', HEADER]],
          whereIn: undefined,
        },
      ]);
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });

    it('header tanpa rincian: tidak menghapus dan tidak mencatat', async () => {
      const { trx, ops } = fakeTrx([], []);

      await expect(
        service.deleteByHeader(HEADER, 'X', 'ADMIN', trx),
      ).resolves.toBe(0);
      expect(ops).toEqual([]);
      expect(logtrail.create).not.toHaveBeenCalled();
    });
  });
});
