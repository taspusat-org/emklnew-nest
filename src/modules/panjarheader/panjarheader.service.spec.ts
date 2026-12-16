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
import { PanjarmuatandetailService } from 'src/modules/panjarmuatandetail/panjarmuatandetail.service';
import { RunningNumberService } from 'src/modules/running-number/running-number.service';
import { UtilsService } from 'src/utils/utils.service';
import { autoMocker } from 'src/test/automock';
import { PanjarheaderService } from './panjarheader.service';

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
 * ada), insert/update/delete dicatat beserta where-nya.
 */
function fakeTrx(firsts: Record<string, unknown>) {
  const ops: Op[] = [];
  const trx = (table: string) => {
    const where: unknown[] = [];
    const builder = {
      select: () => builder,
      where: (...args: unknown[]) => {
        where.push(args.length === 1 ? args[0] : args);
        return builder;
      },
      whereNot: () => builder,
      whereRaw: () => builder,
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
  findRow: (id: string, db: Knex) => Promise<unknown>;
  buildGridWindow: (id: string, ctx: unknown, db: Knex) => Promise<GridWindow>;
  resolveOrder: (
    sortBy?: string,
    sortDirection?: string,
  ) => { col: string; dir: 'asc' | 'desc' };
  toHeaderData: (dto: Record<string, unknown>) => Record<string, unknown>;
  toHttpError: (
    error: unknown,
    fallback: string,
    aksi: 'simpan' | 'hapus',
  ) => HttpException;
  applyFilters: (
    qb: Knex.QueryBuilder,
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

const ROW = {
  id: 'id-1',
  nobukti: 'EPM 0001/XII/2026',
  tglbukti: '05-12-2026',
  jenisorder_id: 'JO-1',
  jenisorder_nama: 'MUATAN',
  biayaemkl_id: 'BE-1',
  biayaemkl_nama: 'SEAL PELAYARAN',
  keterangan: 'TES',
  total: '6660.00',
  modifiedby: 'ADMIN',
  created_at: null,
  updated_at: null,
};

const validDto = {
  tglbukti: '05-12-2026',
  jenisorder_id: 'JO-1',
  biayaemkl_id: 'BE-1',
  keterangan: ' panjar  baru ',
  details: [
    {
      id: 'd-1',
      orderanmuatan_nobukti: '1/XI/MKT/OK/25',
      estimasi: '100,000.00',
      nominal: '95,000.00',
      keterangan: 'x',
    },
  ],
  modifiedby: 'ADMIN',
};

const responseOf = (e: unknown) =>
  (e as HttpException).getResponse() as { message: unknown };

describe('PanjarheaderService', () => {
  let service: PanjarheaderService;
  let internals: Internals;
  let detail: {
    create: jest.Mock;
    findAll: jest.Mock;
    deleteByHeader: jest.Mock;
  };
  let locks: { forceEdit: jest.Mock };
  let runningNumber: { generateRunningNumber: jest.Mock };
  let utils: { getTime: jest.Mock; hasChanges: jest.Mock };
  let logtrail: { create: jest.Mock };

  beforeEach(async () => {
    // autoMocker membuat jest.fn() baru di setiap akses properti, jadi mock
    // yang perlu diperiksa pemanggilannya disediakan sendiri.
    detail = {
      create: jest.fn(() =>
        Promise.resolve({ inserted: 0, updated: 0, deleted: 0 }),
      ),
      findAll: jest.fn(() => Promise.resolve({ data: [] })),
      deleteByHeader: jest.fn(() => Promise.resolve(0)),
    };
    locks = { forceEdit: jest.fn() };
    runningNumber = {
      generateRunningNumber: jest.fn(() =>
        Promise.resolve('EPM 0099/XII/2026'),
      ),
    };
    utils = { getTime: jest.fn(() => 'NOW'), hasChanges: jest.fn(() => false) };
    logtrail = { create: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PanjarheaderService,
        { provide: PanjarmuatandetailService, useValue: detail },
        { provide: LocksService, useValue: locks },
        { provide: RunningNumberService, useValue: runningNumber },
        { provide: UtilsService, useValue: utils },
        { provide: LogtrailService, useValue: logtrail },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get<PanjarheaderService>(PanjarheaderService);
    internals = service as unknown as Internals;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    beforeEach(() => {
      jest.spyOn(internals, 'source').mockReturnValue('u');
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

    it('grid memakai limit halaman', async () => {
      const { db, limitCalls } = fakeDb(120, [{ id: '1' }]);

      const result = await service.findAll(
        { pagination: { page: 1, limit: 50 }, isLookUp: false },
        db,
      );

      expect(limitCalls).toEqual([50]);
      expect(result.pagination.totalPages).toBe(3);
    });
  });

  describe('resolveOrder', () => {
    it('id referensi diurutkan menurut namanya, kolom asing jatuh ke nobukti', () => {
      expect(internals.resolveOrder('jenisorder_id', 'DESC')).toEqual({
        col: 'jenisorder_nama',
        dir: 'desc',
      });
      expect(internals.resolveOrder('biayaemkl_id', 'asc').col).toBe(
        'biayaemkl_nama',
      );
      expect(internals.resolveOrder('total', 'asc').col).toBe('total');
      expect(internals.resolveOrder('nobukti; drop', 'asc').col).toBe(
        'nobukti',
      );
      expect(internals.resolveOrder(undefined, undefined)).toEqual({
        col: 'nobukti',
        dir: 'asc',
      });
    });
  });

  describe('applyFilters (SQL)', () => {
    const knex = knexFactory({ client: 'pg' });
    const sqlOf = (filters: Record<string, string>, search?: string) => {
      const qb = knex.from('vpanjarheader as u').select('u.id');
      internals.applyFilters(qb, filters, search);
      return qb.toSQL().toNative();
    };

    it('periode tglDari/tglSampai = rentang setengah terbuka', () => {
      const { sql, bindings } = sqlOf({
        tglDari: '01-12-2026',
        tglSampai: '31-12-2026',
      });

      expect(sql).toContain('u.tglbukti >= $1::date');
      expect(sql).toContain('u.tglbukti < $2::date + 1');
      expect(bindings).toEqual(['2026-12-01', '2026-12-31']);
    });

    it('tanggal periode tidak valid diabaikan, filter jenisOrderan lama tidak dipakai', () => {
      const { sql, bindings } = sqlOf({
        tglDari: 'bukan-tanggal',
        tglSampai: '',
        jenisOrderan: 'MUATAN',
      });

      expect(sql).not.toContain('tglbukti');
      expect(sql).not.toContain('jenisOrderan');
      expect(bindings).toEqual([]);
    });

    it('filter kolom: tanggal, total tanpa koma, nama referensi', () => {
      const { sql, bindings } = sqlOf({
        tglbukti: '12-2026',
        total: '6,660',
        biayaemkl_nama: 'seal',
      });

      expect(sql).toContain(`to_char(u."tglbukti", 'DD-MM-YYYY') ilike $1`);
      expect(sql).toContain('u."total"::text ilike $2');
      expect(sql).toContain('u."biayaemkl_nama" ilike $3');
      expect(bindings).toEqual(['%12-2026%', '%6660%', '%seal%']);
    });

    it('search hanya ke kolom yang ada di filters', () => {
      const { sql, bindings } = sqlOf(
        { nobukti: '', keterangan: '', tglDari: '' },
        'epm',
      );

      expect(sql).toContain(
        '(u."nobukti" ilike $1 or u."keterangan" ilike $2)',
      );
      expect(bindings).toEqual(['%epm%', '%epm%']);
    });
  });

  describe('toHeaderData', () => {
    it('tanggal ke YYYY-MM-DD, keterangan kapital, id apa adanya', () => {
      expect(internals.toHeaderData(validDto)).toEqual({
        tglbukti: '2026-12-05',
        jenisorder_id: 'JO-1',
        biayaemkl_id: 'BE-1',
        keterangan: 'PANJAR  BARU',
        modifiedby: 'ADMIN',
      });
    });
  });

  describe('toHttpError', () => {
    it('HttpException diteruskan apa adanya', () => {
      const original = new BadRequestException('x');
      expect(internals.toHttpError(original, 'f', 'simpan')).toBe(original);
    });

    it('23505 = nomor bukti kembar (409)', () => {
      expect(
        internals.toHttpError({ code: '23505' }, 'f', 'simpan'),
      ).toBeInstanceOf(ConflictException);
    });

    it('23503 saat simpan dipetakan ke field (nama FK huruf besar juga)', () => {
      const err = internals.toHttpError(
        { code: '23503', constraint: 'FK_panjarheader_biayaemkl_id_biayaemkl' },
        'f',
        'simpan',
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(responseOf(err).message).toEqual([
        {
          path: ['biayaemkl_id'],
          message: 'BIAYA EMKL YANG DIPILIH TIDAK DITEMUKAN',
        },
      ]);
    });

    it('23503 saat hapus = masih dipakai (409)', () => {
      expect(
        internals.toHttpError({ code: '23503' }, 'f', 'hapus'),
      ).toBeInstanceOf(ConflictException);
    });

    it('error lain menjadi 500 berpesan fallback', () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const err = internals.toHttpError(new Error('boom'), 'GAGAL', 'simpan');
      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect(err.message).toBe('GAGAL');
    });
  });

  describe('create', () => {
    const referensiAda = {
      jenisorder: { id: 'JO-1' },
      biayaemkl: { id: 'BE-1' },
    };

    beforeEach(() => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      jest.spyOn(internals, 'buildGridWindow').mockResolvedValue(GRID);
    });

    it('nomor dari running number, statusformat dari parameter, detail ikut tersimpan', async () => {
      const { trx, ops } = fakeTrx({
        ...referensiAda,
        parameter: {
          id: 'P-1',
          grp: 'NOMOR PANJAR BIAYA',
          subgrp: 'NOMOR PANJAR BIAYA',
        },
      });

      const result = await service.create(
        { ...validDto, nobukti: 'DARI-BODY' },
        trx,
      );

      expect(runningNumber.generateRunningNumber).toHaveBeenCalledWith(
        trx,
        'NOMOR PANJAR BIAYA',
        'NOMOR PANJAR BIAYA',
        'panjarheader',
        '2026-12-05',
      );
      const insert = ops.find((op) => op.action === 'insert');
      expect(insert?.payload).toMatchObject({
        id: 'id-baru',
        nobukti: 'EPM 0099/XII/2026',
        statusformat: 'P-1',
        tglbukti: '2026-12-05',
        keterangan: 'PANJAR  BARU',
      });

      expect(detail.create).toHaveBeenCalledTimes(1);
      const [rows, headerId] = detail.create.mock.calls[0] as [
        Array<Record<string, unknown>>,
        string,
      ];
      expect(headerId).toBe('id-baru');
      expect(rows[0]).toMatchObject({
        nobukti: 'EPM 0099/XII/2026',
        nominal: '95,000.00',
        modifiedby: 'ADMIN',
      });

      expect(result).toMatchObject({ newItem: ROW, ...GRID });
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });

    it('detail kosong tetap boleh disimpan', async () => {
      const { trx } = fakeTrx({
        ...referensiAda,
        parameter: { id: 'P-1', grp: 'G', subgrp: 'S' },
      });

      await service.create({ ...validDto, details: [] }, trx);

      expect(detail.create).toHaveBeenCalledWith([], 'id-baru', trx);
    });

    it('jenis order & biaya EMKL tidak ada -> 400 per field, tidak insert', async () => {
      const { trx, ops } = fakeTrx({});

      const error = await service
        .create(validDto, trx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(responseOf(error).message).toEqual([
        {
          path: ['jenisorder_id'],
          message: 'JENIS ORDER YANG DIPILIH TIDAK DITEMUKAN',
        },
        {
          path: ['biayaemkl_id'],
          message: 'BIAYA EMKL YANG DIPILIH TIDAK DITEMUKAN',
        },
      ]);
      expect(ops).toEqual([]);
    });

    it('parameter format nomor tidak ada -> 500 berpesan jelas', async () => {
      const { trx } = fakeTrx(referensiAda);

      const error = await service
        .create(validDto, trx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect((error as Error).message).toContain('NOMOR PANJAR BIAYA');
      expect(runningNumber.generateRunningNumber).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    const existing = {
      nobukti: 'EPM 0001/XII/2026',
      tglbukti: '2026-12-05',
      jenisorder_id: 'JO-1',
      biayaemkl_id: 'BE-1',
      keterangan: 'PANJAR  BARU',
    };

    beforeEach(() => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      jest.spyOn(internals, 'buildGridWindow').mockResolvedValue(GRID);
    });

    it('data tidak ada -> 404', async () => {
      const { trx } = fakeTrx({});

      await expect(
        service.update('id-1', validDto, trx),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(detail.create).not.toHaveBeenCalled();
    });

    it('sedang dikunci pengguna lain -> 409, detail tidak disentuh', async () => {
      const { trx, ops } = fakeTrx({
        panjarheader: existing,
        locks: { editing_by: 'budi' },
      });

      const error = await service
        .update('id-1', validDto, trx)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as Error).message).toContain('BUDI');
      expect(detail.create).not.toHaveBeenCalled();
      expect(ops).toEqual([]);
    });

    it('nobukti tetap dari data lama; header ikut di-update bila hanya detail berubah', async () => {
      detail.create.mockImplementation(() =>
        Promise.resolve({ inserted: 1, updated: 0, deleted: 1 }),
      );
      const { trx, ops } = fakeTrx({
        panjarheader: existing,
        jenisorder: { id: 'JO-1' },
        biayaemkl: { id: 'BE-1' },
      });

      const result = await service.update(
        'id-1',
        { ...validDto, nobukti: 'DIUBAH-DI-BODY' },
        trx,
      );

      const [rows, headerId] = detail.create.mock.calls[0] as [
        Array<Record<string, unknown>>,
        string,
      ];
      expect(headerId).toBe('id-1');
      expect(rows[0].nobukti).toBe('EPM 0001/XII/2026');

      const update = ops.find((op) => op.action === 'update');
      expect(update?.where).toEqual([['id', 'id-1']]);
      expect(update?.payload).not.toHaveProperty('nobukti');
      expect(update?.payload).toMatchObject({ modifiedby: 'ADMIN' });

      const lepasKunci = ops.find(
        (op) => op.action === 'delete' && op.table === 'locks',
      );
      expect(lepasKunci?.where).toEqual([
        { table: 'panjarheader', tableid: 'id-1', editing_by: 'ADMIN' },
      ]);
      expect(result).toMatchObject({ updatedItem: ROW, ...GRID });
    });

    it('tanpa perubahan header maupun detail: tidak meng-update header', async () => {
      const { trx, ops } = fakeTrx({
        panjarheader: existing,
        jenisorder: { id: 'JO-1' },
        biayaemkl: { id: 'BE-1' },
      });

      await service.update('id-1', validDto, trx);

      expect(ops.some((op) => op.action === 'update')).toBe(false);
    });
  });

  describe('delete', () => {
    it('data tidak ada -> 404', async () => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(undefined);
      const { trx } = fakeTrx({});

      await expect(service.delete('id-1', trx, 'ADMIN')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('sedang dikunci pengguna lain -> 409, tidak menghapus', async () => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      const { trx, ops } = fakeTrx({ locks: { editing_by: 'budi' } });

      await expect(service.delete('id-1', trx, 'ADMIN')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(detail.deleteByHeader).not.toHaveBeenCalled();
      expect(ops).toEqual([]);
    });

    it('menghapus detail, header, dan kunci', async () => {
      jest.spyOn(internals, 'findRow').mockResolvedValue(ROW);
      const { trx, ops } = fakeTrx({});

      const result = await service.delete('id-1', trx, 'ADMIN');

      expect(detail.deleteByHeader).toHaveBeenCalledWith(
        'id-1',
        ROW.nobukti,
        'ADMIN',
        trx,
      );
      expect(ops.map((op) => op.table)).toEqual(['panjarheader', 'locks']);
      expect(result.deletedData).toBe(ROW);
      expect(logtrail.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('checkValidasi', () => {
    it('data tidak ada -> failed', async () => {
      const { trx } = fakeTrx({});

      await expect(
        service.checkValidasi('EDIT', 'id-1', 'ADMIN', trx),
      ).resolves.toMatchObject({ status: 'failed' });
      expect(locks.forceEdit).not.toHaveBeenCalled();
    });

    it('EDIT mengambil kunci lewat forceEdit dengan id uuid (string)', async () => {
      locks.forceEdit.mockImplementation(() =>
        Promise.resolve({ status: 'success', message: 'ok' }),
      );
      const { trx } = fakeTrx({ panjarheader: { id: 'id-1' } });

      await expect(
        service.checkValidasi('EDIT', 'id-1', 'ADMIN', trx),
      ).resolves.toEqual({ status: 'success', message: 'ok' });
      expect(locks.forceEdit).toHaveBeenCalledWith(
        'panjarheader',
        'id-1',
        'ADMIN',
        trx,
      );
    });

    it('DELETE ditolak bila dikunci pengguna lain', async () => {
      const { trx } = fakeTrx({
        panjarheader: { id: 'id-1' },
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

  describe('loadReportData', () => {
    it('satu baris per rincian, angka bertipe number', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        data: ROW,
        details: [
          {
            id: 'd-1',
            panjar_id: 'id-1',
            nobukti: ROW.nobukti,
            orderanmuatan_nobukti: '1/XI/MKT/OK/25',
            estimasi: '222.00',
            nominal: '111.50',
            keterangan: 'TES2',
            info: null,
            modifiedby: 'ADMIN',
            created_at: null,
            updated_at: null,
          },
        ],
      });

      const rows = await service.loadReportData(
        'id-1',
        { username: 'admin' },
        {} as Knex,
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        nobukti: ROW.nobukti,
        jenisorderan_nama: 'MUATAN',
        total: 6660,
        estimasi: 222,
        nominal: 111.5,
        keterangan_detail: 'TES2',
        judullaporan: 'LAPORAN PANJAR BIAYA',
        usercetak: 'admin',
      });
    });

    it('panjar tanpa rincian tetap satu baris header', async () => {
      jest
        .spyOn(service, 'findOne')
        .mockResolvedValue({ data: { ...ROW, total: '0' }, details: [] });

      const rows = await service.loadReportData(
        'id-1',
        { username: 'admin', judullaporan: 'JUDUL' },
        {} as Knex,
      );

      expect(rows).toEqual([
        expect.objectContaining({
          total: 0,
          orderanmuatan_nobukti: null,
          estimasi: null,
          nominal: null,
          judullaporan: 'JUDUL',
        }),
      ]);
    });
  });

  it('export: baris TOTAL menjumlah kolom TOTAL', () => {
    const { headers, totalRow } = service.exportSheet;
    expect(totalRow?.sumColumns.map((i) => headers[i])).toEqual(['TOTAL']);
  });
});
