import { Test, TestingModule } from '@nestjs/testing';
import knex, { Knex } from 'knex';
import { autoMocker } from 'src/test/automock';
import { ExportJobService } from 'src/common/report/export-job.service';
import { CabangController } from './cabang.controller';
import { CabangExportRow, CabangService } from './cabang.service';
import { ExportCabangSchema } from './dto/export-cabang.dto';

describe('Cabang export (background job)', () => {
  // Knex tanpa koneksi: hanya untuk merakit SQL lewat toSQL().
  const pg: Knex = knex({ client: 'pg' });

  afterAll(async () => {
    await pg.destroy();
  });

  const buildService = async (): Promise<CabangService> => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [CabangService],
    })
      .useMocker(autoMocker)
      .compile();
    return module.get<CabangService>(CabangService);
  };

  describe('CabangService.buildExportQuery', () => {
    let service: CabangService;

    beforeEach(async () => {
      service = await buildService();
    });

    const toSql = (
      params: Parameters<CabangService['buildExportQuery']>[0],
    ): Knex.Sql => service.buildExportQuery(params, pg).toSQL();

    test('selects from vcabang without paging, default sort nama asc', () => {
      const { sql } = toSql({ filters: {} });
      expect(sql).toContain('from "vcabang" as "a"');
      expect(sql).toContain('order by "a"."nama" asc');
      expect(sql).not.toMatch(/limit|offset/i);
    });

    test('honours a whitelisted sort column and direction', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'kodecabang', sortDirection: 'desc' },
      });
      expect(sql).toContain('order by "a"."kodecabang" desc');
    });

    test('sorts status aktif by its text, always ascending', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'statusaktif', sortDirection: 'desc' },
      });
      expect(sql).toContain('order by "a"."text" asc');
    });

    test('falls back to nama for an unknown sort column', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'nama; drop table cabang', sortDirection: 'asc' },
      });
      expect(sql).toContain('order by "a"."nama" asc');
      expect(sql).not.toContain('drop table');
    });

    test('applies column filters and skips empty ones', () => {
      const { sql, bindings } = toSql({
        filters: { nama: 'jak', statusaktif: 'p-1', keterangan: '' },
      });
      expect(sql).toContain('"a"."nama" ilike ?');
      expect(sql).toContain('"a"."statusaktif" = ?');
      expect(sql).not.toContain('"a"."keterangan" ilike');
      expect(bindings).toEqual(expect.arrayContaining(['%jak%', 'p-1']));
    });

    test('applies global search across filter keys', () => {
      const { sql, bindings } = toSql({
        search: 'medan',
        filters: { kodecabang: '', statusaktif: '' },
      });
      expect(sql).toContain('"a"."kodecabang" ilike ?');
      expect(sql).toContain('"a"."text" ilike ?');
      expect(bindings).toEqual(expect.arrayContaining(['%medan%']));
    });
  });

  describe('CabangService.exportSheet', () => {
    test('maps a row to the same columns as GET /cabang/export', async () => {
      const service = await buildService();
      const row: CabangExportRow = {
        kodecabang: 'JKT',
        nama: 'JAKARTA',
        keterangan: 'PUSAT',
        text: 'AKTIF',
        modifiedby: 'ADMIN',
        created_at: '01-01-2026 08:00:00',
        updated_at: '02-01-2026 09:00:00',
      };

      expect(service.exportSheet.headers).toHaveLength(8);
      expect(service.exportSheet.mapRow(row, 3)).toEqual([
        3,
        'JKT',
        'JAKARTA',
        'PUSAT',
        'AKTIF',
        'ADMIN',
        '01-01-2026 08:00:00',
        '02-01-2026 09:00:00',
      ]);
    });
  });

  describe('CabangController.exportBackground', () => {
    const start = jest.fn().mockReturnValue({ jobId: 'job-1' });
    const stream = jest.fn();
    const cabangService = {
      countExportRows: jest.fn().mockResolvedValue(15),
      buildExportQuery: jest.fn().mockReturnValue({ stream }),
      exportSheet: { headers: ['NO.'], mapRow: jest.fn() },
    };
    let controller: CabangController;

    beforeEach(async () => {
      jest.clearAllMocks();
      const module: TestingModule = await Test.createTestingModule({
        controllers: [CabangController],
        providers: [
          { provide: CabangService, useValue: cabangService },
          { provide: ExportJobService, useValue: { start } },
        ],
      })
        .useMocker(autoMocker)
        .compile();
      controller = module.get<CabangController>(CabangController);
    });

    test('starts an export job and returns its jobId', async () => {
      const result = controller.exportBackground({
        search: 'jak',
        filters: { nama: 'x' },
        sortBy: 'kodecabang',
        sortDirection: 'desc',
      });

      expect(result).toEqual({ jobId: 'job-1' });
      const options = start.mock.calls[0][0];
      expect(options.filename).toMatch(/^laporan_cabang_\d{8}_\d{6}\.xlsx$/);
      expect(options.sheet).toBe(cabangService.exportSheet);

      await options.countRows();
      options.streamRows();
      const expectedParams = {
        search: 'jak',
        filters: { nama: 'x' },
        sort: { sortBy: 'kodecabang', sortDirection: 'desc' },
      };
      expect(cabangService.countExportRows).toHaveBeenCalledWith(
        expectedParams,
        expect.anything(),
      );
      expect(cabangService.buildExportQuery).toHaveBeenCalledWith(
        expectedParams,
        expect.anything(),
      );
      expect(stream).toHaveBeenCalled();
    });

    test('defaults to sort nama asc and empty filters', () => {
      controller.exportBackground({});
      const options = start.mock.calls[0][0];
      options.streamRows();
      expect(cabangService.buildExportQuery).toHaveBeenCalledWith(
        {
          search: undefined,
          filters: {},
          sort: { sortBy: 'nama', sortDirection: 'asc' },
        },
        expect.anything(),
      );
    });
  });

  describe('ExportCabangSchema', () => {
    test('accepts the grid filter state', () => {
      const parsed = ExportCabangSchema.safeParse({
        search: '',
        filters: { nama: '', kodecabang: 'J', statusaktif: null },
        sortBy: 'nama',
        sortDirection: 'asc',
      });
      expect(parsed.success).toBe(true);
    });

    test('rejects an invalid sort direction', () => {
      const parsed = ExportCabangSchema.safeParse({
        sortDirection: 'sideways',
      });
      expect(parsed.success).toBe(false);
    });
  });
});
