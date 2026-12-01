import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { autoMocker } from 'src/test/automock';
import { ContainerService } from './container.service';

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

const makeRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: String(i + 1) }));

describe('ContainerService', () => {
  let service: ContainerService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [ContainerService],
    })
      .useMocker(autoMocker)
      .compile();

    service = module.get<ContainerService>(ContainerService);
    // source() menunjuk view vcontainer; tidak relevan untuk db palsu.
    jest
      .spyOn(service as unknown as { source: () => string }, 'source')
      .mockReturnValue('u');
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('lookup (total <= 500) mengabaikan limit default dan mengembalikan semua baris', async () => {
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

    it('lookup dengan total > 500 tetap pindah ke mode json tanpa data', async () => {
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
});
