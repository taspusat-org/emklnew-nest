import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import knex, { Knex } from 'knex';
import { autoMocker } from 'src/test/automock';
import { UtilsService } from 'src/utils/utils.service';
import { AkuntansiService } from './akuntansi.service';
import { CreateAkuntansiSchema } from './dto/create-akuntansi.dto';
import { UpdateAkuntansiSchema } from './dto/update-akuntansi.dto';
import { ExportAkuntansiSchema } from './dto/export-akuntansi.dto';

// Keunikan nama dicek ke database; di sini diganti stub agar spec tetap murni.
const mockIsRecordExistCI = jest.fn();
jest.mock('src/utils/utils.service', () => ({
  ...jest.requireActual('src/utils/utils.service'),
  isRecordExistCI: (...args: unknown[]) => mockIsRecordExistCI(...args),
}));

describe('AkuntansiService', () => {
  // Knex tanpa koneksi: hanya untuk merakit SQL lewat toSQL().
  const pg: Knex = knex({ client: 'pg' });
  const findFirstReference = jest.fn();
  let service: AkuntansiService;

  afterAll(async () => {
    await pg.destroy();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockIsRecordExistCI.mockResolvedValue(false);
    findFirstReference.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AkuntansiService,
        { provide: UtilsService, useValue: { findFirstReference } },
      ],
    })
      .useMocker(autoMocker)
      .compile();
    service = module.get<AkuntansiService>(AkuntansiService);
  });

  describe('buildExportQuery', () => {
    const toSql = (
      params: Parameters<AkuntansiService['buildExportQuery']>[0],
    ): Knex.Sql => service.buildExportQuery(params, pg).toSQL();

    test('reads vakuntansi without paging, default sort nama asc + id', () => {
      const { sql } = toSql({ filters: {} });
      expect(sql).toContain('from "vakuntansi" as "ak"');
      expect(sql).toContain('order by "ak"."nama" asc, "ak"."id" asc');
      expect(sql).not.toMatch(/limit|offset/i);
    });

    test('sorts status aktif by its text and honours direction', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'statusaktif', sortDirection: 'desc' },
      });
      expect(sql).toContain('order by "ak"."text" desc, "ak"."id" asc');
    });

    test('falls back to nama for an unknown sort column', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'nama; drop table akuntansi', sortDirection: 'asc' },
      });
      expect(sql).toContain('order by "ak"."nama" asc');
      expect(sql).not.toContain('drop table');
    });

    test('applies column filters, skips empty and unknown keys', () => {
      const { sql, bindings } = toSql({
        filters: {
          nama: 'hut',
          statusaktif: 'p-1',
          keterangan: '',
          isreload: 'x',
        },
      });
      expect(sql).toContain('"ak"."nama" ilike ?');
      expect(sql).toContain('"ak"."statusaktif" = ?');
      expect(sql).not.toContain('"ak"."keterangan" ilike');
      expect(sql).not.toContain('isreload');
      expect(bindings).toEqual(expect.arrayContaining(['%hut%', 'p-1']));
    });

    test('filters created_at as a formatted date string', () => {
      const { sql, bindings } = toSql({ filters: { created_at: '08-09' } });
      expect(sql).toContain('TO_CHAR(ak."created_at"');
      expect(bindings).toEqual(expect.arrayContaining(['%08-09%']));
    });

    test('global search spans text, date and status columns', () => {
      const { sql, bindings } = toSql({ search: 'akt', filters: {} });
      expect(sql).toContain('"ak"."nama" ilike ?');
      expect(sql).toContain('"ak"."keterangan" ilike ?');
      expect(sql).toContain('"ak"."text" ilike ?');
      expect(sql).toContain('TO_CHAR(ak."updated_at"');
      expect(bindings.filter((b) => b === '%akt%').length).toBeGreaterThan(5);
    });
  });

  describe('buildPositionQuery', () => {
    test('ranks with the same ORDER BY as the grid and filters by id', () => {
      const { sql, bindings } = service
        .buildPositionQuery(
          'ID-1',
          {
            sortBy: 'keterangan',
            sortDirection: 'desc',
            filters: { nama: 'hut' },
          },
          pg,
        )
        .toSQL();
      expect(sql).toContain(
        'ROW_NUMBER() OVER (ORDER BY "ak"."keterangan" desc, "ak"."id" asc) as posisi',
      );
      expect(sql).toMatch(/from \(select .* from "vakuntansi" as "ak"/);
      expect(sql).toContain('as "r" where "r"."id" = ?');
      expect(bindings).toEqual(expect.arrayContaining(['%hut%', 'ID-1']));
    });

    test('defaults to nama asc for a missing sort', () => {
      const { sql } = service.buildPositionQuery('ID-1', {}, pg).toSQL();
      expect(sql).toContain(
        'ROW_NUMBER() OVER (ORDER BY "ak"."nama" asc, "ak"."id" asc)',
      );
    });
  });

  describe('exportSheet', () => {
    test('maps a row in header order', () => {
      const row = service.exportSheet.mapRow(
        {
          nama: 'HUTANG',
          keterangan: 'HUTANG USAHA',
          text: 'AKTIF',
          modifiedby: 'ADMIN',
          created_at: '01-01-2026 10:00:00',
          updated_at: '02-01-2026 10:00:00',
        },
        1,
      );
      expect(row).toEqual([
        1,
        'HUTANG',
        'HUTANG USAHA',
        'AKTIF',
        'ADMIN',
        '01-01-2026 10:00:00',
        '02-01-2026 10:00:00',
      ]);
      expect(row).toHaveLength(service.exportSheet.headers.length);
    });
  });

  describe('delete', () => {
    test('refuses to delete a row still referenced by another table', async () => {
      findFirstReference.mockResolvedValue({
        ref_table: 'typeakuntansi',
        ref_column: 'akuntansi_id',
      });

      const attempt = service.delete('ID-1', {} as Knex.Transaction, 'ADMIN');
      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(attempt).rejects.toThrow(/typeakuntansi/);
    });
  });

  describe('DTO', () => {
    const valid = { nama: 'Hutang', keterangan: 'KET', statusaktif: 'P-1' };

    test('create accepts extra grid state keys', async () => {
      await expect(
        CreateAkuntansiSchema.parseAsync({
          ...valid,
          sortBy: 'nama',
          limit: 50,
        }),
      ).resolves.toBeTruthy();
    });

    test('create rejects empty required fields with field paths', async () => {
      const result = await CreateAkuntansiSchema.safeParseAsync({
        nama: '',
        keterangan: ' ',
        statusaktif: '',
      });
      expect(result.success).toBe(false);
      const paths = result.success
        ? []
        : result.error.errors.map((e) => e.path[0]);
      expect(paths).toEqual(
        expect.arrayContaining(['nama', 'keterangan', 'statusaktif']),
      );
    });

    test('create rejects a duplicate nama', async () => {
      mockIsRecordExistCI.mockResolvedValue(true);
      const result = await CreateAkuntansiSchema.safeParseAsync(valid);
      expect(result.success).toBe(false);
      expect(!result.success && result.error.errors[0].path).toEqual(['nama']);
    });

    test('update does not run the uniqueness check in the pipe', async () => {
      mockIsRecordExistCI.mockResolvedValue(true);
      await expect(
        UpdateAkuntansiSchema.parseAsync({ ...valid, id: 'ID-1' }),
      ).resolves.toBeTruthy();
      expect(mockIsRecordExistCI).not.toHaveBeenCalled();
    });

    test('export payload rejects an invalid sort direction', () => {
      expect(
        ExportAkuntansiSchema.safeParse({ sortDirection: 'sideways' }).success,
      ).toBe(false);
    });
  });
});
