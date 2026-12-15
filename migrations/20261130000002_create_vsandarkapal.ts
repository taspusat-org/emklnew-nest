import type { Knex } from 'knex';

/**
 * View `vsandarkapal`: sumber data grid, lookup, report, dan export modul
 * sandarkapal (`SandarkapalService.source()`), yaitu tabel `sandarkapal` +
 * teks/memo STATUS AKTIF dari `parameter`.
 *
 * Kolom harus sama dengan yang dibaca service (alias `u.*`). Kolom baru cukup
 * ditambah di akhir daftar; `CREATE OR REPLACE VIEW` menolak mengganti nama,
 * urutan, atau tipe kolom yang sudah ada (untuk itu drop view dulu).
 *
 * Kolom `info` sengaja tidak ikut: hanya ada di migration MSSQL dan tidak
 * dibaca/ditulis service.
 *
 * Sebelum view ini ada, GET /sandarkapal akan 500. Jalankan hanya file ini,
 * bukan migrate:latest (migration lama MSSQL ikut dicoba dan gagal):
 *   npx knex migrate:up 20261130000002_create_vsandarkapal.ts --knexfile src/knexfile.ts
 */
const VIEW = 'vsandarkapal';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT
      s.id,
      s.nama,
      s.keterangan,
      s.statusaktif,
      s.modifiedby,
      s.created_at,
      s.updated_at,
      p.text AS statusaktif_text,
      p.memo AS statusaktif_memo
    FROM sandarkapal s
    LEFT JOIN parameter p ON s.statusaktif = p.id
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${VIEW};`);
}
