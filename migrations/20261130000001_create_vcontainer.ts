import type { Knex } from 'knex';

/**
 * View `vcontainer`: sumber data grid, lookup, report, dan export modul
 * container (`ContainerService.source()`), yaitu tabel `container` + teks/memo
 * STATUS AKTIF dari `parameter`.
 *
 * Kolom harus sama dengan yang dibaca service (alias `u.*`). Kolom baru cukup
 * ditambah di akhir daftar; `CREATE OR REPLACE VIEW` menolak mengganti nama,
 * urutan, atau tipe kolom yang sudah ada (untuk itu drop view dulu).
 *
 * Sebelum view ini ada, GET /container akan 500. Jalankan hanya file ini, bukan
 * migrate:latest (migration lama MSSQL ikut dicoba dan gagal):
 *   npx knex migrate:up 20261130000001_create_vcontainer.ts --knexfile src/knexfile.ts
 */
const VIEW = 'vcontainer';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT
      c.id,
      c.nama,
      c.keterangan,
      c.statusaktif,
      c.modifiedby,
      c.created_at,
      c.updated_at,
      p.text AS statusaktif_text,
      p.memo AS statusaktif_memo
    FROM container c
    LEFT JOIN parameter p ON c.statusaktif = p.id
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${VIEW};`);
}
