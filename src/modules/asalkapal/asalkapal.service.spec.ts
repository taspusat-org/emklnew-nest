import { Test, TestingModule } from '@nestjs/testing';
import knex, { Knex } from 'knex';
import { autoMocker } from 'src/test/automock';
import { AsalkapalService } from './asalkapal.service';
import { CreateAsalKapalSchema } from './dto/create-asalkapal.dto';
import { ExportAsalKapalSchema } from './dto/export-asalkapal.dto';

describe('AsalkapalService', () => {
  // Knex tanpa koneksi: hanya untuk merakit SQL lewat toSQL().
  const pg: Knex = knex({ client: 'pg' });
  let service: AsalkapalService;

  afterAll(async () => {
    await pg.destroy();
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [AsalkapalService],
    })
      .useMocker(autoMocker)
      .compile();
    service = module.get<AsalkapalService>(AsalkapalService);
  });

  describe('buildExportQuery', () => {
    const toSql = (
      params: Parameters<AsalkapalService['buildExportQuery']>[0],
    ): Knex.Sql => service.buildExportQuery(params, pg).toSQL();

    test('reads vasalkapal without paging, default sort cabang asc + id', () => {
      const { sql } = toSql({ filters: {} });
      expect(sql).toContain('from "vasalkapal" as "ak"');
      expect(sql).toContain('order by "ak"."cabang" asc, "ak"."id" asc');
      expect(sql).not.toMatch(/limit|offset/i);
    });

    test('sorts status aktif by its text and honours direction', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'statusaktif', sortDirection: 'desc' },
      });
      expect(sql).toContain('order by "ak"."text" desc, "ak"."id" asc');
    });

    test('falls back to cabang for an unknown sort column', () => {
      const { sql } = toSql({
        filters: {},
        sort: { sortBy: 'cabang; drop table asalkapal', sortDirection: 'asc' },
      });
      expect(sql).toContain('order by "ak"."cabang" asc');
      expect(sql).not.toContain('drop table');
    });

    test('applies column filters, skips empty and unknown keys', () => {
      const { sql, bindings } = toSql({
        filters: {
          cabang: 'jkt',
          statusaktif: 'p-1',
          keterangan: '',
          isreload: 'x',
        },
      });
      expect(sql).toContain('"ak"."cabang" ilike ?');
      expect(sql).toContain('"ak"."statusaktif" = ?');
      expect(sql).not.toContain('"ak"."keterangan" ilike');
      expect(sql).not.toContain('isreload');
      expect(bindings).toEqual(expect.arrayContaining(['%jkt%', 'p-1']));
    });

    test('matches nominal by display format or plain number', () => {
      const { sql, bindings } = toSql({ filters: { nominal: '10,000' } });
      expect(sql).toContain(
        "TO_CHAR(ak.nominal, 'FM999,999,999,999,990.00') ILIKE ?",
      );
      expect(sql).toContain('CAST(ak.nominal AS TEXT) ILIKE ?');
      expect(bindings).toEqual(expect.arrayContaining(['%10,000%']));
    });

    test('global search spans text, date, status and nominal columns', () => {
      const { sql, bindings } = toSql({ search: 'btg', filters: {} });
      expect(sql).toContain('"ak"."cabang" ilike ?');
      expect(sql).toContain('"ak"."container" ilike ?');
      expect(sql).toContain('"ak"."text" ilike ?');
      expect(sql).toContain('TO_CHAR(ak."created_at", \'DD-MM-YYYY');
      expect(bindings.filter((b) => b === '%btg%').length).toBeGreaterThan(5);
    });
  });

  describe('buildPositionQuery', () => {
    test('ranks with the same ORDER BY as the grid and filters by id', () => {
      const { sql, bindings } = service
        .buildPositionQuery(
          'ID-1',
          {
            sortBy: 'container',
            sortDirection: 'desc',
            filters: { cabang: 'jkt' },
          },
          pg,
        )
        .toSQL();
      expect(sql).toContain(
        'ROW_NUMBER() OVER (ORDER BY "ak"."container" desc, "ak"."id" asc) as posisi',
      );
      expect(sql).toMatch(/from \(select .* from "vasalkapal" as "ak"/);
      expect(sql).toContain('as "r" where "r"."id" = ?');
      expect(bindings).toEqual(expect.arrayContaining(['%jkt%', 'ID-1']));
    });

    test('defaults to cabang asc for a missing sort', () => {
      const { sql } = service.buildPositionQuery('ID-1', {}, pg).toSQL();
      expect(sql).toContain(
        'ROW_NUMBER() OVER (ORDER BY "ak"."cabang" asc, "ak"."id" asc)',
      );
    });
  });

  describe('exportSheet', () => {
    test('maps a row in header order with numeric nominal', () => {
      const row = service.exportSheet.mapRow(
        {
          cabang: 'JKT',
          keterangan: 'KET',
          nominal: '10000.0',
          container: '1 X 20`',
          text: 'AKTIF',
          modifiedby: 'ADMIN',
          created_at: '01-01-2026 10:00:00',
          updated_at: '02-01-2026 10:00:00',
        },
        1,
      );
      expect(row).toEqual([
        1,
        'JKT',
        'KET',
        10000,
        '1 X 20`',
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
      cabang_id: 'C-1',
      keterangan: 'KET',
      nominal: '30,000.00',
      container_id: 'CT-1',
      statusaktif: 'P-1',
    };

    test('accepts formatted nominal and extra grid state keys', async () => {
      await expect(
        CreateAsalKapalSchema.parseAsync({
          ...valid,
          sortBy: 'cabang',
          limit: 50,
        }),
      ).resolves.toBeTruthy();
    });

    test('rejects empty required fields with field paths', async () => {
      const result = await CreateAsalKapalSchema.safeParseAsync({
        cabang_id: '',
        keterangan: ' ',
        nominal: '',
        container_id: '',
        statusaktif: '',
      });
      expect(result.success).toBe(false);
      const paths = result.success
        ? []
        : result.error.errors.map((e) => e.path[0]);
      expect(paths).toEqual(
        expect.arrayContaining([
          'cabang_id',
          'keterangan',
          'nominal',
          'container_id',
          'statusaktif',
        ]),
      );
    });

    test('export payload rejects an invalid sort direction', () => {
      expect(
        ExportAsalKapalSchema.safeParse({ sortDirection: 'sideways' }).success,
      ).toBe(false);
    });
  });
});
