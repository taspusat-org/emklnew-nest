import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ExportJobService } from 'src/common/report/export-job.service';
import { dbMssql } from 'src/common/utils/db';
import { autoMocker } from 'src/test/automock';
import { PengembaliankasgantungheaderController } from './pengembaliankasgantungheader.controller';
import { PengembaliankasgantungheaderService } from './pengembaliankasgantungheader.service';

// Controller hanya membuka transaksi; tidak ada koneksi DB di unit test.
jest.mock('src/common/utils/db', () => ({
  dbMssql: { transaction: jest.fn() },
}));

type Ctrl = PengembaliankasgantungheaderController;
type Trx = { commit: jest.Mock; rollback: jest.Mock };
type Req = Parameters<Ctrl['create']>[1];
type CreateBody = Parameters<Ctrl['create']>[0];
type UpdateBody = Parameters<Ctrl['update']>[1];
type FindAllQuery = Parameters<Ctrl['findAll']>[0];
type ExportBody = Parameters<Ctrl['exportBackground']>[0];

const req = { user: { user: { username: 'admin' } } } as unknown as Req;

const body = {
  tglbukti: '16-12-2026',
  bank_id: 'B-1',
  keterangan: 'TES',
  details: [{ kasgantung_nobukti: 'KG-1', nominal: '100.00' }],
};

describe('PengembaliankasgantungheaderController', () => {
  let controller: Ctrl;
  let service: Record<
    | 'create'
    | 'update'
    | 'delete'
    | 'findAll'
    | 'findOne'
    | 'loadExportBuktiHeader'
    | 'buildExportBuktiSheet',
    jest.Mock
  >;
  let exportJob: { start: jest.Mock };
  let trx: Trx;

  beforeEach(async () => {
    trx = {
      commit: jest.fn(() => Promise.resolve()),
      rollback: jest.fn(() => Promise.resolve()),
    };
    // Mock modul dipakai bersama antar test: hitungan panggilan direset.
    (dbMssql.transaction as unknown as jest.Mock)
      .mockClear()
      .mockImplementation(() => Promise.resolve(trx));
    service = {
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      findAll: jest.fn(),
      findOne: jest.fn(),
      loadExportBuktiHeader: jest.fn(),
      buildExportBuktiSheet: jest.fn(() => ({ sheetName: 'x' })),
    };
    exportJob = { start: jest.fn(() => ({ jobId: 'job-1' })) };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PengembaliankasgantungheaderController],
      providers: [
        { provide: PengembaliankasgantungheaderService, useValue: service },
        { provide: ExportJobService, useValue: exportJob },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<Ctrl>(PengembaliankasgantungheaderController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('create', () => {
    it('berhasil: modifiedby dari token, commit ditunggu', async () => {
      service.create.mockImplementation(() =>
        Promise.resolve({ newItem: { id: 'x' } }),
      );

      await expect(
        controller.create({ ...body } as CreateBody, req),
      ).resolves.toEqual({ newItem: { id: 'x' } });
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ modifiedby: 'admin' }),
        trx,
      );
      expect(trx.commit).toHaveBeenCalledTimes(1);
      expect(trx.rollback).not.toHaveBeenCalled();
    });

    it('400 (sisa kas gantung) tetap 400, transaksi di-rollback', async () => {
      const error = new BadRequestException([
        {
          path: ['details', 0, 'nominal'],
          message: 'NOMINAL KAS GANTUNG KG-1 MELEBIHI SISA (SISA 50.00)',
        },
      ]);
      service.create.mockImplementation(() => Promise.reject(error));

      await expect(
        controller.create({ ...body } as CreateBody, req),
      ).rejects.toBe(error);
      expect(trx.rollback).toHaveBeenCalledTimes(1);
      expect(trx.commit).not.toHaveBeenCalled();
    });

    it('error tak terduga -> 500 berpesan umum', async () => {
      service.create.mockImplementation(() =>
        Promise.reject(new Error('koneksi putus')),
      );

      const error = await controller
        .create({ ...body } as CreateBody, req)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect((error as Error).message).toBe(
        'GAGAL MENYIMPAN DATA PENGEMBALIAN KAS GANTUNG.',
      );
      expect(trx.rollback).toHaveBeenCalledTimes(1);
    });
  });

  it('update: 409 (sedang dikunci) diteruskan, transaksi di-rollback', async () => {
    const error = new ConflictException('DATA SEDANG DIEDIT OLEH BUDI.');
    service.update.mockImplementation(() => Promise.reject(error));

    await expect(
      controller.update('id-1', { ...body } as UpdateBody, req),
    ).rejects.toBe(error);
    expect(service.update).toHaveBeenCalledWith(
      'id-1',
      expect.objectContaining({ modifiedby: 'admin' }),
      trx,
    );
    expect(trx.rollback).toHaveBeenCalledTimes(1);
  });

  it('delete: 404 diteruskan (bukan 200 untuk id fiktif)', async () => {
    const error = new NotFoundException('TIDAK DITEMUKAN');
    service.delete.mockImplementation(() => Promise.reject(error));

    await expect(controller.delete('id-x', req)).rejects.toBe(error);
    expect(service.delete).toHaveBeenCalledWith('id-x', trx, 'admin');
    expect(trx.rollback).toHaveBeenCalledTimes(1);
  });

  it('findAll: periode, bank & filter kolom diteruskan, tanpa transaksi', async () => {
    service.findAll.mockImplementation(() => Promise.resolve({ data: [] }));

    await controller.findAll({
      search: '',
      page: '2',
      limit: '50',
      sortBy: '',
      isLookUp: 'false',
      tglDari: '01-12-2026',
      tglSampai: '31-12-2026',
      bank_id: 'B-1',
      nobukti: 'PKG',
    } as unknown as FindAllQuery);

    expect(dbMssql.transaction).not.toHaveBeenCalled();
    expect(service.findAll).toHaveBeenCalledWith(
      {
        search: '',
        filters: {
          tglDari: '01-12-2026',
          tglSampai: '31-12-2026',
          bank_id: 'B-1',
          nobukti: 'PKG',
        },
        pagination: { page: 2, limit: 50 },
        sort: { sortBy: 'nobukti', sortDirection: 'asc' },
        isLookUp: false,
      },
      dbMssql,
    );
  });

  it('findOne: tanpa transaksi', async () => {
    service.findOne.mockImplementation(() =>
      Promise.resolve({ data: {}, details: [] }),
    );

    await controller.findOne('id-1');

    expect(dbMssql.transaction).not.toHaveBeenCalled();
    expect(service.findOne).toHaveBeenCalledWith('id-1', dbMssql);
  });

  it('export per bukti: header dibaca dulu, nama file dari nobukti', async () => {
    service.loadExportBuktiHeader.mockImplementation(() =>
      Promise.resolve({ nobukti: 'PKG 0001/XII/2026' }),
    );

    await expect(
      controller.exportBackground({ id: 7 } as unknown as ExportBody),
    ).resolves.toEqual({ jobId: 'job-1' });

    expect(service.loadExportBuktiHeader).toHaveBeenCalledWith('7', dbMssql);
    const [job] = exportJob.start.mock.calls[0] as [{ filename: string }];
    expect(job.filename).toMatch(
      /^pengembalian_kas_gantung_PKG0001XII2026_\d{8}_\d{6}\.xlsx$/,
    );
  });
});
