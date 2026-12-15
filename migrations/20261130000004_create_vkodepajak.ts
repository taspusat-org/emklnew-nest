import type { Knex } from 'knex';

/**
 * View `vkodepajak`: sumber data grid, lookup, report, dan export modul
 * kodepajak (`KodePajakService.source()`), yaitu tabel `kodepajak` + teks/memo
 * STATUS AKTIF dari `parameter`.
 *
 * Kolom harus sama dengan yang dibaca service (alias `u.*`). Kolom baru cukup
 * ditambah di akhir daftar; `CREATE OR REPLACE VIEW` menolak mengganti nama,
 * urutan, atau tipe kolom yang sudah ada (untuk itu drop view dulu).
 *
 * Sebelum view ini ada, GET /kodepajak akan 500. Jalankan hanya file ini, bukan
 * migrate:latest (migration lama MSSQL ikut dicoba dan gagal):
 *   npx knex migrate:up 20261130000004_create_vkodepajak.ts --knexfile src/knexfile.ts
 */
const VIEW = 'vkodepajak';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT
      k.id,
      k.kode,
      k.keterangan,
      k.statusaktif,
      k.modifiedby,
      k.created_at,
      k.updated_at,
      p.text AS statusaktif_text,
      p.memo AS statusaktif_memo
    FROM kodepajak k
    LEFT JOIN parameter p ON k.statusaktif = p.id
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${VIEW};`);
}
