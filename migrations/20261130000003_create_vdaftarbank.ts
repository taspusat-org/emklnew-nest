import type { Knex } from 'knex';

/**
 * View `vdaftarbank`: sumber data grid, lookup, report, dan export modul
 * daftarbank (`DaftarBankService.source()`), yaitu tabel `daftarbank` +
 * teks/memo STATUS AKTIF dari `parameter`.
 *
 * Kolom harus sama dengan yang dibaca service (alias `u.*`). Kolom baru cukup
 * ditambah di akhir daftar; `CREATE OR REPLACE VIEW` menolak mengganti nama,
 * urutan, atau tipe kolom yang sudah ada (untuk itu drop view dulu).
 *
 * Sebelum view ini ada, GET /daftarbank akan 500. Jalankan hanya file ini,
 * bukan migrate:latest (migration lama MSSQL ikut dicoba dan gagal):
 *   npx knex migrate:up 20261130000003_create_vdaftarbank.ts --knexfile src/knexfile.ts
 */
const VIEW = 'vdaftarbank';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT
      d.id,
      d.nama,
      d.keterangan,
      d.statusaktif,
      d.modifiedby,
      d.created_at,
      d.updated_at,
      p.text AS statusaktif_text,
      p.memo AS statusaktif_memo
    FROM daftarbank d
    LEFT JOIN parameter p ON d.statusaktif = p.id
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${VIEW};`);
}
