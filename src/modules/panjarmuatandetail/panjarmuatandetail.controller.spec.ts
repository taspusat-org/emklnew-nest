import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { dbMssql } from 'src/common/utils/db';
import { autoMocker } from 'src/test/automock';
import { PanjarmuatandetailController } from './panjarmuatandetail.controller';
import { PanjarmuatandetailService } from './panjarmuatandetail.service';

jest.mock('src/common/utils/db', () => ({
  dbMssql: { transaction: jest.fn() },
}));

type FindAllQuery = Parameters<PanjarmuatandetailController['findAll']>[0];

describe('PanjarmuatandetailController', () => {
  let controller: PanjarmuatandetailController;
  let service: { findAll: jest.Mock };

  beforeEach(async () => {
    service = { findAll: jest.fn(() => Promise.resolve({ data: [] })) };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PanjarmuatandetailController],
      providers: [{ provide: PanjarmuatandetailService, useValue: service }],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<PanjarmuatandetailController>(
      PanjarmuatandetailController,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('panjar_id dipisah dari filter kolom; sort default urutan input', async () => {
    await controller.findAll({
      panjar_id: 'H-1',
      page: '1',
      limit: '0',
      isLookUp: 'false',
      nominal: '1,250',
    } as unknown as FindAllQuery);

    expect(dbMssql.transaction).not.toHaveBeenCalled();
    expect(service.findAll).toHaveBeenCalledWith(
      'H-1',
      {
        search: undefined,
        filters: { nominal: '1,250' },
        pagination: { page: 1, limit: 0 },
        sort: { sortBy: 'created_at', sortDirection: 'asc' },
      },
      dbMssql,
    );
  });
});
