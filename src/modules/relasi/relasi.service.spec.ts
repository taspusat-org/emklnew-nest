import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import knex, { Knex } from 'knex';
import { autoMocker } from 'src/test/automock';
import { UtilsService } from 'src/utils/utils.service';
import { RelasiService } from './relasi.service';
import { CreateRelasiSchema } from './dto/create-relasi.dto';
import { ExportRelasiSchema } from './dto/export-relasi.dto';

const utilsMock = {
  hasChanges: (newData: object, existing: object) =>
    UtilsService.prototype.hasChanges(newData, existing),
  getTime: () => '2026-12-07 10:00:00',
  lockAndDestroy: jest.fn(),
  findFirstReference: jest.fn(),
};

/** Knex palsu: hanya mencatat update dan mengembalikan baris yang disiapkan. */
const makeTrx = (tableRow: object | undefined, viewRow: object = {}) => {
  const updates: Record<string, unknown>[] = [];
  const trx = jest.fn((table: string) => {
    const qb = {
      select: jest.fn(() => qb),
      where: jest.fn(() => qb),
      first: jest.fn(async () =>
        table === 'relasi' ? tableRow : { id: 'ID-1', ...viewRow },
      ),
      update: jest.fn(async (data: Record<string, unknown>) => {
        updates.push(data);
        return 1;
      }),
    };
    return qb;
  });
  Object.assign(trx, { raw: jest.fn((sql: string) => sql) });
  return { trx: trx as unknown as Knex.Transaction, updates };
};

describe('RelasiService', () => {
  // Knex tanpa koneksi: hanya untuk merakit SQL lewat toSQL().
  const pg: Knex = knex({ client: 'pg' });
  let service: RelasiService;

  afterAll(async () => {
    await pg.destroy();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RelasiService,
        { provide: UtilsService, useValue: utilsMock },
      ],
    })
      .useMocker(autoMocker)
      .compile();
    service = module.get<RelasiService>(RelasiService);
  });

  describe('buildExportQuery', () => {
    const toSql = (
      params: Parameters<RelasiService['buildExportQuery']>[0],
    ): Knex.Sql => service.buildExportQuery(params, pg).toSQL();

    test('reads vrelasi without paging, default sort nama asc + id', () => {
      const { sql } = toSql({ filters: {} });
      expect(sql).toContain('from "vrelasi" as "r"');
      expect(sql).toContain('order by "r"."nama" asc, "r"."id" asc');
      expect(sql).not.toMatch(/limit|offset/i);
    });

    test('sorts status columns by their text and honours direction', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'statusrelasi', sortDirection: 'desc' },
      });
      expect(sql).toContain(
        'order by "r"."statusrelasi_text" desc, "r"."id" asc',
      );
    });

    test('falls back to nama for an unknown sort column', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'nama; drop table relasi', sortDirection: 'asc' },
      });
      expect(sql).toContain('order by "r"."nama" asc');
      expect(sql).not.toContain('drop table');
    });

    test('applies column filters, skips empty and unknown keys', () => {
      const { sql, bindings } = toSql({
        filters: {
          nama: 'abadi',
          statusrelasi: 'P-1',
          statusaktif: 'P-2',
          alamat: '',
          isreload: 'x',
        },
      });
      expect(sql).toContain('"r"."nama" ilike ?');
      expect(sql).toContain('"r"."statusrelasi" = ?');
      expect(sql).toContain('"r"."statusaktif" = ?');
      expect(sql).not.toContain('"r"."alamat" ilike');
      expect(sql).not.toContain('isreload');
      expect(bindings).toEqual(
        expect.arrayContaining(['%abadi%', 'P-1', 'P-2']),
      );
    });

    test('matches COA filter on code or keterangan', () => {
      const { sql, bindings } = toSql({ filters: { coagiro_ket: '1100' } });
      expect(sql).toContain(
        '("r"."coagiro" ilike ? or "r"."coagiro_ket" ilike ?)',
      );
      expect(bindings.filter((b) => b === '%1100%')).toHaveLength(2);
    });

    test('global search spans text, status, COA and date columns', () => {
      const { sql, bindings } = toSql({ search: 'kas', filters: {} });
      expect(sql).toContain('"r"."nama" ilike ?');
      expect(sql).toContain('"r"."statusrelasi_text" ilike ?');
      expect(sql).toContain('"r"."coahutang_ket" ilike ?');
      expect(sql).toContain('TO_CHAR(r."created_at", \'DD-MM-YYYY');
      expect(bindings.filter((b) => b === '%kas%').length).toBeGreaterThan(10);
    });
  });

  describe('buildPositionQuery', () => {
    test('ranks with the same ORDER BY as the grid and filters by id', () => {
      const { sql, bindings } = service
        .buildPositionQuery(
          'ID-1',
          {
            sortBy: 'coahutang_ket',
            sortDirection: 'desc',
            filters: { nama: 'abadi' },
          },
          pg,
        )
        .toSQL();
      expect(sql).toContain(
        'ROW_NUMBER() OVER (ORDER BY "r"."coahutang_ket" desc, "r"."id" asc) as posisi',
      );
      expect(sql).toMatch(/from \(select .* from "vrelasi" as "r"/);
      expect(sql).toContain('as "rk" where "rk"."id" = ?');
      expect(bindings).toEqual(expect.arrayContaining(['%abadi%', 'ID-1']));
    });

    test('defaults to nama asc for a missing sort', () => {
      const { sql } = service.buildPositionQuery('ID-1', {}, pg).toSQL();
      expect(sql).toContain(
        'ROW_NUMBER() OVER (ORDER BY "r"."nama" asc, "r"."id" asc)',
      );
    });
  });

  describe('update', () => {
    test('nested caller: missing relasi is a silent no-op', async () => {
      const { trx, updates } = makeTrx(undefined);
      await expect(
        service.update('ID-X', { nama: 'A' }, trx),
      ).resolves.toBeUndefined();
      expect(updates).toHaveLength(0);
    });

    test('grid caller: missing relasi is a 404', async () => {
      const { trx } = makeTrx(undefined);
      await expect(
        service.update('ID-X', { nama: 'A' }, trx, { withGridPosition: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    test('writes only sent columns, uppercases text, keeps id case', async () => {
      const { trx, updates } = makeTrx({
        id: 'ID-1',
        nama: 'LAMA',
        statusrelasi: 'p-old',
        coagiro: '1100-1005',
        alamat: 'JL. LAMA',
      });
      const result = await service.update(
        'ID-1',
        {
          nama: ' pt abadi ',
          statusrelasi: 'p-new',
          coagiro: '',
          filters: { nama: 'x' },
          sortBy: 'nama',
        },
        trx,
      );

      expect(updates).toEqual([
        {
          nama: 'PT ABADI',
          statusrelasi: 'p-new',
          coagiro: null,
          updated_at: '2026-12-07 10:00:00',
        },
      ]);
      expect(result).toEqual({ updatedItem: { id: 'ID-1' } });
    });

    test('skips the UPDATE when nothing changed', async () => {
      const { trx, updates } = makeTrx({
        id: 'ID-1',
        nama: 'PT ABADI',
        statusaktif: 'p-1',
      });
      await service.update(
        'ID-1',
        { nama: 'pt abadi', statusaktif: 'p-1' },
        trx,
      );
      expect(updates).toHaveLength(0);
    });
  });

  describe('delete', () => {
    test('reports 404 instead of logging when the row is gone', async () => {
      utilsMock.lockAndDestroy.mockResolvedValueOnce(true);
      const { trx } = makeTrx(undefined);
      await expect(service.delete('ID-X', trx, 'ADMIN')).resolves.toEqual({
        status: 404,
        message: 'Data Relasi tidak ditemukan',
      });
    });

    test('maps an FK violation to a conflict', async () => {
      utilsMock.lockAndDestroy.mockRejectedValueOnce(
        Object.assign(new Error('fk'), { code: '23503' }),
      );
      const { trx } = makeTrx(undefined);
      await expect(service.delete('ID-1', trx, 'ADMIN')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    test('assertDeletable names the table that still uses the relasi', async () => {
      utilsMock.findFirstReference.mockResolvedValueOnce({
        ref_table: 'supplier',
        ref_column: 'relasi_id',
      });
      const { trx } = makeTrx(undefined);
      await expect(service.assertDeletable('ID-1', trx)).rejects.toThrow(
        'Relasi tidak dapat dihapus karena masih digunakan pada tabel supplier.',
      );
    });

    test('assertDeletable passes for an unused relasi', async () => {
      utilsMock.findFirstReference.mockResolvedValueOnce(null);
      const { trx } = makeTrx(undefined);
      await expect(
        service.assertDeletable('ID-1', trx),
      ).resolves.toBeUndefined();
    });
  });

  describe('exportSheet', () => {
    test('maps a row in header order and joins COA code with keterangan', () => {
      const row = service.exportSheet.mapRow(
        {
          nama: 'PT ABADI',
          statusrelasi_text: 'SUPPLIER',
          coagiro: '1100-1005',
          coagiro_ket: 'Kas Fisik - Mks',
          coapiutang: null,
          coapiutang_ket: null,
          coahutang: '2100-0001',
          coahutang_ket: null,
          statustitip_text: 'TIDAK',
          titipcabang: null,
          alamat: 'JL. A',
          npwp: '01.234',
          namapajak: null,
          alamatpajak: null,
          statusaktif_text: 'AKTIF',
          modifiedby: 'ADMIN',
          created_at: '01-01-2026 10:00:00',
          updated_at: '02-01-2026 10:00:00',
        },
        1,
      );
      expect(row).toEqual([
        1,
        'PT ABADI',
        'SUPPLIER',
        '1100-1005 - Kas Fisik - Mks',
        '',
        '2100-0001',
        'TIDAK',
        null,
        'JL. A',
        '01.234',
        null,
        null,
        'AKTIF',
        'ADMIN',
        '01-01-2026 10:00:00',
        '02-01-2026 10:00:00',
      ]);
      expect(row).toHaveLength(service.exportSheet.headers.length);
    });
  });

  describe('DTO', () => {
    const valid = {
      statusrelasi: 'P-1',
      nama: 'PT ABADI',
      statusaktif: 'P-2',
    };

    test('accepts optional lookups left empty and extra grid state', async () => {
      await expect(
        CreateRelasiSchema.parseAsync({
          ...valid,
          coagiro: '',
          titipcabang_id: null,
          sortBy: 'nama',
          limit: 50,
          filters: { nama: '' },
        }),
      ).resolves.toBeTruthy();
    });

    test('rejects empty required fields with field paths', async () => {
      const result = await CreateRelasiSchema.safeParseAsync({
        statusrelasi: '',
        nama: ' ',
      });
      expect(result.success).toBe(false);
      const paths = result.success
        ? []
        : result.error.errors.map((e) => e.path[0]);
      expect(paths).toEqual(
        expect.arrayContaining(['statusrelasi', 'nama', 'statusaktif']),
      );
    });

    test('export payload rejects an invalid sort direction', () => {
      expect(
        ExportRelasiSchema.safeParse({ sortDirection: 'sideways' }).success,
      ).toBe(false);
    });
  });
});
