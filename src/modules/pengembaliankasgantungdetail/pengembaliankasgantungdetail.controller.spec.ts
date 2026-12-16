import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { dbMssql } from 'src/common/utils/db';
import { autoMocker } from 'src/test/automock';
import { PengembaliankasgantungdetailController } from './pengembaliankasgantungdetail.controller';
import { PengembaliankasgantungdetailService } from './pengembaliankasgantungdetail.service';

jest.mock('src/common/utils/db', () => ({
  dbMssql: { transaction: jest.fn() },
}));

type FindAllQuery = Parameters<
  PengembaliankasgantungdetailController['findAll']
>[0];

describe('PengembaliankasgantungdetailController', () => {
  let controller: PengembaliankasgantungdetailController;
  let service: { findAll: jest.Mock };

  beforeEach(async () => {
    service = { findAll: jest.fn(() => Promise.resolve({ data: [] })) };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PengembaliankasgantungdetailController],
      providers: [
        { provide: PengembaliankasgantungdetailService, useValue: service },
      ],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<PengembaliankasgantungdetailController>(
      PengembaliankasgantungdetailController,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('nobukti dipisah dari filter kolom; tanpa transaksi', async () => {
    await controller.findAll({
      nobukti: 'PKG 0001/XII/2026',
      page: '2',
      limit: '50',
      sortBy: 'nominal',
      sortDirection: 'desc',
      isLookUp: 'false',
      nominal: '1,250',
    } as unknown as FindAllQuery);

    expect(dbMssql.transaction).not.toHaveBeenCalled();
    expect(service.findAll).toHaveBeenCalledWith(
      'PKG 0001/XII/2026',
      {
        search: undefined,
        filters: { nominal: '1,250' },
        pagination: { page: 2, limit: 50 },
        sort: { sortBy: 'nominal', sortDirection: 'desc' },
      },
      dbMssql,
    );
  });

  it('sort default urutan input, limit kosong = semua baris', async () => {
    await controller.findAll({
      nobukti: 'PKG 0001/XII/2026',
    } as unknown as FindAllQuery);

    expect(service.findAll).toHaveBeenCalledWith(
      'PKG 0001/XII/2026',
      expect.objectContaining({
        pagination: { page: 1, limit: 0 },
        sort: { sortBy: 'created_at', sortDirection: 'asc' },
      }),
      dbMssql,
    );
  });
});
