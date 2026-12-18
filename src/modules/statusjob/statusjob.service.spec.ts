import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import knexFactory, { Knex } from 'knex';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { LocksService } from 'src/modules/locks/locks.service';
import { UtilsService } from 'src/utils/utils.service';
import { autoMocker } from 'src/test/automock';
import { StatusjobService } from './statusjob.service';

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
 * Transaksi palsu: `first()` mengembalikan `firsts[table]` (undefined = tidak
 * ada), query yang di-await langsung mengembalikan `rows[table]`, dan
 * insert/update/delete dicatat beserta where-nya.
 */
function fakeTrx(
  firsts: Record<string, unknown> = {},
  rows: Record<string, unknown[]> = {},
) {
  const ops: Op[] = [];
  const trx = (table: string) => {
    const where: unknown[] = [];
    const builder: Record<string, unknown> = {
      select: () => builder,
      join: () => builder,
      where: (...args: unknown[]) => {
        where.push(args.length === 1 ? args[0] : args);
        return builder;
      },
      whereIn: () => builder,
      whereNot: () => builder,
      whereNotIn: () => builder,
      whereRaw: () => builder,
      limit: () => builder,
      modify: (fn: (qb: unknown) => void) => {
        fn(builder);
        return builder;
      },
      first: () => Promise.resolve(firsts[table]),
      insert: (payload: unknown) => {
        ops.push({ table, action: 'insert', where, payload });
        return Promise.resolve([1]);
      },
      update: (payload: unknown) => {
        ops.push({ table, action: 'update', where, payload });
        return Promise.resolve(1);
      },
      delete: () => {
        ops.push({ table, action: 'delete', where });
        return Promise.resolve(1);
      },
      then: (
        resolve: (v: unknown) => unknown,
        reject?: (e: unknown) => unknown,
      ) => Promise.resolve(rows[table] ?? []).then(resolve, reject),
    };
    return builder;
  };
  const fn = Object.assign(trx, { raw: (sql: string) => sql });
  return { trx: fn as unknown as Knex.Transaction, ops };
}

/** Knex palsu untuk findAll: count lewat `.first()`, data di-await langsung. */
function fakeDb(total: number, rows: Array<{ id: string }>) {
  const limitCalls: number[] = [];
  const builder = {
    count: () => builder,
    select: () => builder,
    modify: () => builder,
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
  const db = { from: () => builder, raw: (sql: string) => sql };
  return { db: db as unknown as Knex, limitCalls };
}

type GridWindow = {
  itemIndex: number;
  pageNumber: number;
  fetchedPages: number[];
  pagedData: Record<number, unknown[]>;
};

/** Akses method privat tanpa `any`. */
type Internals = {
  source: () => string;
  sourceGrup: () => string;
  findGroupRow: (key: string, db: Knex) => Promise<unknown>;
  buildGridWindow: (key: string, ctx: unknown, db: Knex) => Promise<GridWindow>;
  resolveGroupOrder: (
    sortBy?: string,
    sortDirection?: string,
  ) => { col: string; dir: 'asc' | 'desc' };
  resolveDetailOrder: (
    sortBy?: string,
    sortDirection?: string,
  ) => { col: string; dir: 'asc' | 'desc' };
  groupKey: (group: Record<string, string>) => string;
  toGroup: (dto: Record<string, unknown>) => Record<string, string>;
  toHttpError: (
    error: unknown,
    fallback: string,
    aksi: 'simpan' | 'hapus',
  ) => HttpException;
  applyGroupFilters: (
    qb: Knex.QueryBuilder,
    filters?: Record<string, string>,
    search?: string,
  ) => void;
  applyDetailFilters: (
    qb: Knex.QueryBuilder,
    tglstatus: string,
    filters?: Record<string, string>,
    search?: string,
  ) => void;
};

const GRID: GridWindow = {
  itemIndex: 0,
  pageNumber: 1,
  fetchedPages: [1],
  pagedData: { 1: [] },
};

const JENIS = 'JO-MUATAN';
const STATUS = 'ST-MASUK-GUDANG';
const KEY = `2026-12-17|${JENIS}|${STATUS}`;

const GROUP_ROW = {
  id: KEY,
  tglstatus: '17-12-2026',
  jenisorder_id: JENIS,
  jenisorder_nama: 'MUATAN',
  statusjob: STATUS,
  statusjob_nama: 'MASUK GUDANG',
};

const validDto = {
  tglstatus: '17-12-2026',
  jenisorder_id: JENIS,
  statusjob: STATUS,
  details: [
    { job: 'job-a', keterangan: ' masuk  a ' },
    { job: 'job-b', keterangan: 'b' },
  ],
  modifiedby: 'ADMIN',
};

/** Data referensi yang lolos assertReferensiAda + assertJobValid. */
const REFERENSI_OK = {
  firsts: {
    jenisorder: { id: JENIS, nama: 'MUATAN' },
    parameter: {
      id: STATUS,
      grp: 'DATA STATUS JOB',
      subgrp: 'ORDERANMUATAN',
      text: 'MASUK GUDANG',
    },
  } as Record<string, unknown>,
  rows: {
    orderanmuatan: [{ id: 'job-a' }, { id: 'job-b' }, { id: 'job-c' }],
  } as Record<string, unknown[]>,
};

const responseOf = (e: unknown) =>
  (e as HttpException).getResponse() as { message: unknown };

describe('StatusjobService', () => {
  let service: StatusjobService;
  let internals: Internals;
  let locks: { forceEdit: jest.Mock };
  let utils: { getTime: jest.Mock };
  let logtrail: { create: jest.Mock };

  beforeEach(async () => {
    // autoMocker membuat jest.fn() baru di setiap akses properti, jadi mock
    // yang perlu diperiksa pemanggilannya disediakan sendiri.
    locks = { forceEdit: jest.fn() };
    utils = { getTime: jest.fn(() => 'NOW') };
    logtrail = { create: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StatusjobService,
        { provide: LocksService, useValue: locks },
        { provide: UtilsService, useValue: utils },
        { provide: LogtrailService, useValue: logtrail },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get<StatusjobService>(StatusjobService);
    internals = service as unknown as Internals;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    beforeEach(() => {
      jest.spyOn(internals, 'sourceGrup').mockReturnValue('u');
    });

    it('grid memakai limit halaman', async () => {
      const { db, limitCalls } = fakeDb(120, [{ id: '1' }]);

      const result = await service.findAll(
        { pagination: { page: 1, limit: 50 }, isLookUp: false },
        db,
      );

      expect(limitCalls).toEqual([50]);
      expect(result.pagination.totalPages).toBe(3);
      expect(result.type).toBe('local');
    });

    it('limit 0 = tanpa limit', async () => {
      const { db, limitCalls } = fakeDb(3, [{ id: '1' }]);

      await service.findAll({ pagination: { page: 1, limit: 0 } }, db);

      expect(limitCalls).toEqual([]);
    });
  });

  describe('resolve order', () => {
    it('header: kolom di luar whitelist jatuh ke tglstatus, arah dihormati', () => {
      expect(internals.resolveGroupOrder('jenisorder_nama', 'DESC')).toEqual({
        col: 'jenisorder_nama',
        dir: 'desc',
      });
      expect(internals.resolveGroupOrder('id; drop', 'asc').col).toBe(
        'tglstatus',
      );
      expect(internals.resolveGroupOrder(undefined, undefined)).toEqual({
        col: 'tglstatus',
        dir: 'asc',
      });
    });

    it('detail: key lama *_text dipetakan, kolom asing jatuh ke job_nama', () => {
      expect(internals.resolveDetailOrder('shipper_text', 'desc')).toEqual({
        col: 'shipper_nama',
        dir: 'desc',
      });
      expect(internals.resolveDetailOrder('tglorder', 'asc').col).toBe(
        'tglorder',
      );
      expect(internals.resolveDetailOrder('x; drop', 'asc').col).toBe(
        'job_nama',
      );
    });
  });

  describe('applyGroupFilters (SQL)', () => {
    const knex = knexFactory({ client: 'pg' });
    const sqlOf = (filters: Record<string, string>, search?: string) => {
      const qb = knex.from('vstatusjobgrup as u').select('u.id');
      internals.applyGroupFilters(qb, filters, search);
      return qb.toSQL().toNative();
    };

    it('hanya status DATA STATUS JOB, jenis order & jenis status dipasang', () => {
      const { sql, bindings } = sqlOf({
        jenisOrderan: JENIS,
        jenisStatusJob: STATUS,
      });

      expect(sql).toContain('"u"."statusjob_grp" = $1');
      expect(sql).toContain('"u"."jenisorder_id" = $2');
      expect(sql).toContain('"u"."statusjob" = $3');
      expect(bindings).toEqual(['DATA STATUS JOB', JENIS, STATUS]);
    });

    it.each([
      [{ jenisStatusJob: STATUS }],
      [{ jenisOrderan: JENIS }],
      [{ jenisOrderan: 'null', jenisStatusJob: STATUS }],
      [{ jenisOrderan: JENIS, jenisStatusJob: '' }],
    ])('jenis order/status belum dipilih (%j) = hasil kosong', (filters) => {
      const { sql } = sqlOf(filters as Record<string, string>);

      expect(sql).toContain('1 = 0');
    });

    it('periode tglDari/tglSampai berdiri sendiri; tanggal tak valid diabaikan', () => {
      const both = sqlOf({
        jenisOrderan: JENIS,
        jenisStatusJob: STATUS,
        tglDari: '01-12-2026',
        tglSampai: '31-12-2026',
      });
      expect(both.sql).toContain('u.tglstatus >= $4::date');
      expect(both.sql).toContain('u.tglstatus <= $5::date');
      expect(both.bindings.slice(3)).toEqual(['2026-12-01', '2026-12-31']);

      const onlyFrom = sqlOf({
        jenisOrderan: JENIS,
        jenisStatusJob: STATUS,
        tglDari: '01-12-2026',
        tglSampai: 'bukan-tanggal',
      });
      expect(onlyFrom.sql).toContain('u.tglstatus >= $4::date');
      expect(onlyFrom.sql).not.toContain('<=');
    });

    it('filter kolom tglstatus & search memakai teks DD-MM-YYYY', () => {
      const { sql, bindings } = sqlOf(
        {
          jenisOrderan: JENIS,
          jenisStatusJob: STATUS,
          tglstatus: '12-2026',
          kolomasing: 'x',
        },
        '17-12',
      );

      expect(sql).toContain(`to_char(u.tglstatus, 'DD-MM-YYYY') ilike $4`);
      expect(sql).toContain(`to_char(u."tglstatus", 'DD-MM-YYYY') ilike $5`);
      expect(sql).not.toContain('kolomasing');
      expect(bindings.slice(3)).toEqual(['%17-12%', '%12-2026%']);
    });
  });

  describe('applyDetailFilters (SQL)', () => {
    const knex = knexFactory({ client: 'pg' });
    const sqlOf = (filters: Record<string, string>, search?: string) => {
      const qb = knex.from('vstatusjob as u').select('u.id');
      internals.applyDetailFilters(qb, '2026-12-17', filters, search);
      return qb.toSQL().toNative();
    };

    it('selalu dibatasi tanggal & status DATA STATUS JOB', () => {
      const { sql, bindings } = sqlOf({});

      expect(sql).toContain('"u"."statusjob_grp" = $1');
      expect(sql).toContain('u.tglstatus = $2::date');
      expect(bindings).toEqual(['DATA STATUS JOB', '2026-12-17']);
    });

    it('jenis order & jenis status menyaring bila dikirim, "null" diabaikan', () => {
      const { sql, bindings } = sqlOf({
        jenisOrderan: JENIS,
        jenisStatusJob: 'null',
      });

      expect(sql).toContain('"u"."jenisorder_id" = $3');
      expect(sql).not.toContain('"u"."statusjob" =');
      expect(bindings).toEqual(['DATA STATUS JOB', '2026-12-17', JENIS]);
    });

    it('filter kolom: key lama *_text dipetakan, tanggal order memakai to_char, kolom asing diabaikan', () => {
      const { sql, bindings } = sqlOf({
        job_text: 'ORD',
        shipper_text: 'maju',
        tglorder: '12-2026',
        kolomasing: 'x',
        keterangan: '',
      });

      expect(sql).toContain('u."job_nama" ilike $3');
      expect(sql).toContain('u."shipper_nama" ilike $4');
      expect(sql).toContain(`to_char(u."tglorder", 'DD-MM-YYYY') ilike $5`);
      expect(sql).not.toContain('kolomasing');
      expect(bindings.slice(2)).toEqual(['%ORD%', '%maju%', '%12-2026%']);
    });

    it('search mencari ke semua kolom detail, tidak bergantung key filters', () => {
      const { sql, bindings } = sqlOf({}, 'abc');

      expect(sql).toContain('u."job_nama" ilike');
      expect(sql).toContain('u."lokasistuffing_nama" ilike');
      expect(sql).toContain(`to_char(u."tglorder", 'DD-MM-YYYY') ilike`);
      expect(bindings.filter((b) => b === '%abc%')).toHaveLength(8);
    });
  });

  describe('toGroup / groupKey', () => {
    it('tanggal DD-MM-YYYY jadi YYYY-MM-DD, kunci = tgl|jenis|status', () => {
      const group = internals.toGroup(validDto);

      expect(group).toEqual({
        tglstatus: '2026-12-17',
        jenisorder_id: JENIS,
        statusjob: STATUS,
      });
      expect(internals.groupKey(group)).toBe(KEY);
    });

    it('tanggal tidak valid = 400 di field tglstatus', () => {
      try {
        internals.toGroup({ ...validDto, tglstatus: '31-02-2026' });
        throw new Error('seharusnya gagal');
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect(responseOf(e).message).toEqual([
          { path: ['tglstatus'], message: 'TANGGAL TIDAK VALID (DD-MM-YYYY)' },
        ]);
      }
    });
  });

  describe('checkValidasi', () => {
    const group = {
      tglstatus: '17-12-2026',
      jenisorder_id: JENIS,
      statusjob: STATUS,
    };

    it('kelompok tidak ada = failed', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(undefined);
      const { trx } = fakeTrx();

      const result = await service.checkValidasi('EDIT', group, 'ADMIN', trx);

      expect(result.status).toBe('failed');
      expect(locks.forceEdit).not.toHaveBeenCalled();
    });

    it('EDIT mengunci kelompok dengan kunci tgl|jenis|status', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      locks.forceEdit.mockReturnValue(
        Promise.resolve({ status: 'success', message: 'ok' }),
      );
      const { trx } = fakeTrx();

      const result = await service.checkValidasi('EDIT', group, 'ADMIN', trx);

      expect(locks.forceEdit).toHaveBeenCalledWith(
        'statusjob',
        KEY,
        'ADMIN',
        trx,
      );
      expect(result).toEqual({ status: 'success', message: 'ok' });
    });

    it('DELETE ditolak bila dikunci pengguna lain', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      const { trx } = fakeTrx({ locks: { editing_by: 'budi' } });

      const result = await service.checkValidasi('DELETE', group, 'ADMIN', trx);

      expect(result.status).toBe('failed');
      expect(result.message).toContain('BUDI');
    });

    it('DELETE aman bila tidak dikunci', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      const { trx } = fakeTrx();

      const result = await service.checkValidasi('DELETE', group, 'ADMIN', trx);

      expect(result.status).toBe('success');
    });
  });

  describe('create', () => {
    beforeEach(() => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      jest.spyOn(internals, 'buildGridWindow').mockResolvedValue(GRID);
    });

    it('menyimpan satu baris per job; keterangan kapital, id job apa adanya', async () => {
      const { trx, ops } = fakeTrx(REFERENSI_OK.firsts, REFERENSI_OK.rows);

      const result = await service.create(validDto, trx);

      const inserts = ops.filter(
        (o) => o.table === 'statusjob' && o.action === 'insert',
      );
      expect(inserts).toHaveLength(2);
      expect(inserts[0].payload).toEqual({
        id: 'id-baru',
        statusjob: STATUS,
        job: 'job-a',
        tglstatus: '2026-12-17',
        keterangan: 'MASUK  A',
        jenisorder_id: JENIS,
        modifiedby: 'ADMIN',
        created_at: 'NOW',
        updated_at: 'NOW',
      });
      expect(logtrail.create).toHaveBeenCalledTimes(2);
      expect(result.newItem).toEqual(GROUP_ROW);
      expect(result.pageNumber).toBe(1);
    });

    it('job yang sudah punya status yang sama ditolak (400, pesan alert)', async () => {
      const { trx, ops } = fakeTrx(REFERENSI_OK.firsts, {
        ...REFERENSI_OK.rows,
        'statusjob as s': [{ job_nama: 'ord 1', tglstatus: '01-12-2026' }],
      });

      await expect(service.create(validDto, trx)).rejects.toMatchObject({
        status: 400,
      });
      expect(ops.filter((o) => o.action === 'insert')).toHaveLength(0);

      try {
        await service.create(validDto, trx);
      } catch (e) {
        expect(responseOf(e).message).toBe(
          'JOB ORD 1 SUDAH MEMILIKI STATUS MASUK GUDANG PADA TANGGAL 01-12-2026.',
        );
      }
    });

    it('job yang tidak ada di orderan muatan ditolak', async () => {
      const { trx } = fakeTrx(REFERENSI_OK.firsts, {
        orderanmuatan: [{ id: 'job-a' }],
      });

      await expect(service.create(validDto, trx)).rejects.toThrow(
        'JOB YANG DIPILIH TIDAK DITEMUKAN.',
      );
    });

    it('jenis status milik jenis order lain ditolak di field statusjob', async () => {
      const { trx } = fakeTrx(
        {
          ...REFERENSI_OK.firsts,
          parameter: {
            id: STATUS,
            grp: 'DATA STATUS JOB',
            subgrp: 'ORDERANBONGKARAN',
            text: 'MASUK GUDANG',
          },
        },
        REFERENSI_OK.rows,
      );

      try {
        await service.create(validDto, trx);
        throw new Error('seharusnya gagal');
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect(responseOf(e).message).toEqual([
          {
            path: ['statusjob'],
            message:
              'JENIS STATUS JOB MASUK GUDANG TIDAK TERSEDIA UNTUK JENIS ORDERAN MUATAN',
          },
        ]);
      }
    });

    it('status milik sistem (TGL BOOKING) tidak bisa dipilih', async () => {
      const { trx } = fakeTrx(
        {
          ...REFERENSI_OK.firsts,
          parameter: {
            id: STATUS,
            grp: 'STATUS JOB',
            subgrp: 'ORDERANMUATAN',
            text: 'TGL BOOKING',
          },
        },
        REFERENSI_OK.rows,
      );

      await expect(service.create(validDto, trx)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('kelompok yang sedang diedit pengguna lain = 409', async () => {
      const { trx } = fakeTrx(
        { ...REFERENSI_OK.firsts, locks: { editing_by: 'budi' } },
        REFERENSI_OK.rows,
      );

      await expect(service.create(validDto, trx)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('update', () => {
    const existing = [
      { id: 'r1', job: 'job-a', keterangan: 'A' },
      { id: 'r2', job: 'job-b', keterangan: 'B' },
    ];

    beforeEach(() => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      jest.spyOn(internals, 'buildGridWindow').mockResolvedValue(GRID);
    });

    const trxWith = (extra: Record<string, unknown[]> = {}) =>
      fakeTrx(REFERENSI_OK.firsts, {
        ...REFERENSI_OK.rows,
        statusjob: existing,
        ...extra,
      });

    it('tanggal di body harus sama dengan route', async () => {
      const { trx } = trxWith();

      try {
        await service.update(
          '18-12-2026',
          {
            ...validDto,
            details: [{ id: 'r1', job: 'job-a', keterangan: 'A' }],
          },
          trx,
        );
        throw new Error('seharusnya gagal');
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect(responseOf(e).message).toEqual([
          { path: ['tglstatus'], message: 'TANGGAL TIDAK DAPAT DIUBAH' },
        ]);
      }
    });

    it('kelompok tidak ada = 404', async () => {
      const { trx } = fakeTrx(REFERENSI_OK.firsts, REFERENSI_OK.rows);

      await expect(
        service.update('17-12-2026', validDto, trx),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sinkron penuh: baris dibuang ikut terhapus, berubah diperbarui, tanpa id ditambah', async () => {
      const { trx, ops } = trxWith();

      await service.update(
        '17-12-2026',
        {
          ...validDto,
          details: [
            // r1: keterangan berubah; r2 tidak dikirim (dihapus); job-c baru.
            { id: 'r1', job: 'job-a', keterangan: 'a baru' },
            { job: 'job-c', keterangan: 'c' },
          ],
        },
        trx,
      );

      const writes = ops.filter((o) => o.table === 'statusjob');
      expect(writes.map((o) => o.action)).toEqual([
        'delete',
        'update',
        'insert',
      ]);
      expect(writes[0].where).toEqual([['id', 'r2']]);
      expect(writes[1].payload).toEqual({
        job: 'job-a',
        keterangan: 'A BARU',
        modifiedby: 'ADMIN',
        updated_at: 'NOW',
      });
      expect(writes[2].payload).toMatchObject({
        id: 'id-baru',
        job: 'job-c',
        keterangan: 'C',
        tglstatus: '2026-12-17',
      });
      const trail = logtrail.create.mock.calls.map(
        (c) => (c[0] as { aksi: string }).aksi,
      );
      expect(trail).toEqual(['DELETE', 'EDIT', 'ADD']);
    });

    it('baris tidak berubah tidak ditulis ulang; kunci edit pengguna dilepas', async () => {
      const { trx, ops } = trxWith();

      await service.update(
        '17-12-2026',
        {
          ...validDto,
          details: [
            { id: 'r1', job: 'job-a', keterangan: 'a' },
            { id: 'r2', job: 'job-b', keterangan: 'b' },
          ],
        },
        trx,
      );

      expect(ops.filter((o) => o.table === 'statusjob')).toHaveLength(0);
      const lockOps = ops.filter((o) => o.table === 'locks');
      expect(lockOps).toHaveLength(1);
      expect(lockOps[0]).toMatchObject({
        action: 'delete',
        where: [{ table: 'statusjob', tableid: KEY, editing_by: 'ADMIN' }],
      });
    });

    it('dikunci pengguna lain = 409 dan tidak ada yang ditulis', async () => {
      const { trx, ops } = fakeTrx(
        { ...REFERENSI_OK.firsts, locks: { editing_by: 'budi' } },
        { ...REFERENSI_OK.rows, statusjob: existing },
      );

      await expect(
        service.update('17-12-2026', validDto, trx),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ops.filter((o) => o.table === 'statusjob')).toHaveLength(0);
    });
  });

  describe('delete', () => {
    const rowsOf = [
      { id: 'r1', job: 'job-a' },
      { id: 'r2', job: 'job-b' },
    ];

    it('menghapus seluruh job kelompok, melepas kunci, logtrail per baris', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      const { trx, ops } = fakeTrx(
        { parameter: { id: STATUS } },
        { statusjob: rowsOf },
      );

      const result = await service.delete(
        '17-12-2026',
        { jenisorder_id: JENIS, statusjob: STATUS },
        trx,
        'ADMIN',
      );

      expect(result).toEqual({
        status: 200,
        message: 'Data deleted successfully',
        deletedData: GROUP_ROW,
      });
      expect(
        ops.filter((o) => o.table === 'statusjob' && o.action === 'delete'),
      ).toHaveLength(1);
      expect(
        ops.some((o) => o.table === 'locks' && o.action === 'delete'),
      ).toBe(true);
      expect(logtrail.create).toHaveBeenCalledTimes(2);
    });

    it('kelompok tidak ada = 404 (bukan sukses palsu)', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(undefined);
      const { trx, ops } = fakeTrx();

      await expect(
        service.delete(
          '17-12-2026',
          { jenisorder_id: JENIS, statusjob: STATUS },
          trx,
          'ADMIN',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ops).toHaveLength(0);
    });

    it('status milik sistem (bukan DATA STATUS JOB) = 404', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      // parameter grp DATA STATUS JOB tidak ditemukan -> first() undefined.
      const { trx, ops } = fakeTrx({}, { statusjob: rowsOf });

      await expect(
        service.delete(
          '17-12-2026',
          { jenisorder_id: JENIS, statusjob: STATUS },
          trx,
          'ADMIN',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ops).toHaveLength(0);
    });

    it('dikunci pengguna lain = 409', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(GROUP_ROW);
      const { trx } = fakeTrx(
        { parameter: { id: STATUS }, locks: { editing_by: 'budi' } },
        { statusjob: rowsOf },
      );

      await expect(
        service.delete(
          '17-12-2026',
          { jenisorder_id: JENIS, statusjob: STATUS },
          trx,
          'ADMIN',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('status milik sistem (approval orderan)', () => {
    it('addSystemStatus menulis TGL BOOKING dan mengembalikan status 200', async () => {
      const { trx, ops } = fakeTrx({ parameter: { id: 'p-booking' } });

      const result = await service.addSystemStatus(
        {
          job: 'booking-1',
          tglstatus: '2026-12-17',
          jenisorder_id: JENIS,
          modifiedby: 'ADMIN',
        },
        trx,
      );

      expect(result).toEqual({ status: 200, id: 'id-baru' });
      expect(ops).toHaveLength(1);
      expect(ops[0].payload).toEqual({
        id: 'id-baru',
        statusjob: 'p-booking',
        job: 'booking-1',
        tglstatus: '2026-12-17',
        keterangan: null,
        jenisorder_id: JENIS,
        modifiedby: 'ADMIN',
        created_at: 'NOW',
        updated_at: 'NOW',
      });
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });

    it('addSystemStatus: parameter TGL BOOKING hilang = 500 berpesan jelas', async () => {
      const { trx } = fakeTrx();

      await expect(
        service.addSystemStatus(
          {
            job: 'b',
            tglstatus: '2026-12-17',
            jenisorder_id: JENIS,
            modifiedby: 'ADMIN',
          },
          trx,
        ),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
    });

    it('removeSystemStatusByJob menghapus baris job dan mengembalikan status 200', async () => {
      const { trx, ops } = fakeTrx(
        { parameter: { id: 'p-booking' } },
        { statusjob: [{ id: 'r1' }] },
      );

      const result = await service.removeSystemStatusByJob(
        { job: 'booking-1', jenisorder_id: JENIS },
        'ADMIN',
        trx,
      );

      expect(result).toEqual({ status: 200, deleted: 1 });
      expect(ops).toEqual([
        { table: 'statusjob', action: 'delete', where: [['id', 'r1']] },
      ]);
    });

    it('removeSystemStatusByJob: tidak ada baris = tidak error (bukan 500)', async () => {
      const { trx, ops } = fakeTrx({ parameter: { id: 'p-booking' } });

      const result = await service.removeSystemStatusByJob(
        { job: 'booking-1' },
        'ADMIN',
        trx,
      );

      expect(result).toEqual({ status: 200, deleted: 0 });
      expect(ops).toHaveLength(0);
    });
  });

  describe('toHttpError', () => {
    it('HttpException dilewatkan apa adanya', () => {
      const original = new NotFoundException('x');

      expect(internals.toHttpError(original, 'F', 'simpan')).toBe(original);
    });

    it('23503 saat simpan dipetakan ke field dari nama constraint (huruf besar/kecil)', () => {
      const e = internals.toHttpError(
        { code: '23503', constraint: 'FK_statusjob_jenisorderan' },
        'F',
        'simpan',
      );

      expect(e).toBeInstanceOf(BadRequestException);
      expect(responseOf(e).message).toEqual([
        {
          path: ['jenisorder_id'],
          message: 'JENIS ORDERAN YANG DIPILIH TIDAK DITEMUKAN',
        },
      ]);
    });

    it('23503 saat hapus = 409; error lain = 500 berpesan Indonesia', () => {
      expect(
        internals.toHttpError({ code: '23503' }, 'F', 'hapus'),
      ).toBeInstanceOf(ConflictException);
      const e = internals.toHttpError(new Error('boom'), 'GAGAL X.', 'simpan');
      expect(e).toBeInstanceOf(InternalServerErrorException);
      expect(responseOf(e).message).toBe('GAGAL X.');
    });
  });

  describe('export', () => {
    it('buildExportSheet memuat info kelompok & 9 kolom', () => {
      const sheet = service.buildExportSheet({
        tglstatus: '17-12-2026',
        jenisorder_nama: 'MUATAN',
        statusjob_nama: 'MASUK GUDANG',
      });

      expect(sheet.headers).toHaveLength(9);
      expect(sheet.infoLines?.map((l) => l.value)).toEqual([
        '17-12-2026',
        'MUATAN',
        'MASUK GUDANG',
      ]);
      expect(
        sheet.mapRow(
          {
            job_nama: 'J1',
            tglorder: '01-12-2026',
            nocontainer: 'C',
            noseal: 'S',
            shipper_nama: 'SH',
            nosp: 'SP',
            lokasistuffing_nama: 'L',
            keterangan: 'K',
          },
          3,
        ),
      ).toEqual([3, 'J1', '01-12-2026', 'C', 'S', 'SH', 'SP', 'L', 'K']);
    });

    it('loadExportGroup: kelompok tidak ada = 404', async () => {
      jest.spyOn(internals, 'findGroupRow').mockResolvedValue(undefined);
      const { db } = fakeDb(0, []);

      await expect(
        service.loadExportGroup(
          { tglstatus: '17-12-2026', jenisorder_id: JENIS, statusjob: STATUS },
          db,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
