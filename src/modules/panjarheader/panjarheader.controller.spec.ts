import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { dbMssql } from 'src/common/utils/db';
import { autoMocker } from 'src/test/automock';
import { PanjarheaderController } from './panjarheader.controller';
import { PanjarheaderService } from './panjarheader.service';

// Controller hanya membuka transaksi; tidak ada koneksi DB di unit test.
jest.mock('src/common/utils/db', () => ({
  dbMssql: { transaction: jest.fn() },
}));

type Trx = { commit: jest.Mock; rollback: jest.Mock };
type Req = Parameters<PanjarheaderController['create']>[1];
type CreateBody = Parameters<PanjarheaderController['create']>[0];
type UpdateBody = Parameters<PanjarheaderController['update']>[1];
type FindAllQuery = Parameters<PanjarheaderController['findAll']>[0];

const req = { user: { user: { username: 'admin' } } } as unknown as Req;

const body = {
  tglbukti: '05-12-2026',
  jenisorder_id: 'JO-1',
  biayaemkl_id: 'BE-1',
  keterangan: 'TES',
  details: [],
};

describe('PanjarheaderController', () => {
  let controller: PanjarheaderController;
  let service: Record<
    'create' | 'update' | 'delete' | 'findAll' | 'findOne',
    jest.Mock
  >;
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
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PanjarheaderController],
      providers: [{ provide: PanjarheaderService, useValue: service }],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<PanjarheaderController>(PanjarheaderController);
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

    it('400 dari service tetap 400 (tidak dibungkus jadi 500)', async () => {
      const error = new BadRequestException([
        { path: ['details', 0, 'nominal'], message: 'NOMINAL HARUS ANGKA' },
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
      expect((error as Error).message).toBe('GAGAL MENYIMPAN DATA PANJAR.');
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

  it('delete: 404 diteruskan, username dari token', async () => {
    const error = new NotFoundException('DATA PANJAR TIDAK DITEMUKAN.');
    service.delete.mockImplementation(() => Promise.reject(error));

    await expect(controller.delete('id-1', req)).rejects.toBe(error);
    expect(service.delete).toHaveBeenCalledWith('id-1', trx, 'admin');
    expect(trx.rollback).toHaveBeenCalledTimes(1);
  });

  it('findAll: periode & filter kolom diteruskan, tanpa transaksi', async () => {
    service.findAll.mockImplementation(() => Promise.resolve({ data: [] }));

    await controller.findAll({
      search: '',
      page: '2',
      limit: '50',
      sortBy: '',
      isLookUp: 'false',
      tglDari: '01-12-2026',
      tglSampai: '31-12-2026',
      nobukti: 'EPM',
    } as unknown as FindAllQuery);

    expect(dbMssql.transaction).not.toHaveBeenCalled();
    expect(service.findAll).toHaveBeenCalledWith(
      {
        search: '',
        filters: {
          tglDari: '01-12-2026',
          tglSampai: '31-12-2026',
          nobukti: 'EPM',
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
});
