import type { Knex } from 'knex';

/**
 * View `vjenismuatan`: sumber data grid, lookup, report, dan export modul
 * jenismuatan (`JenisMuatanService.source()`), yaitu tabel `jenismuatan` +
 * teks/memo STATUS AKTIF dari `parameter`.
 *
 * Kolom harus sama dengan yang dibaca service (alias `u.*`). Kolom baru cukup
 * ditambah di akhir daftar; `CREATE OR REPLACE VIEW` menolak mengganti nama,
 * urutan, atau tipe kolom yang sudah ada (untuk itu drop view dulu). Kolom
 * `info` di tabel sengaja tidak ikut: tidak dipakai form maupun service.
 *
 * Sebelum view ini ada, GET /jenismuatan akan 500. Knex CLI dan
 * `npm run migrate:*` tidak bisa dipakai di DB ini (`knex_migrations.id` tanpa
 * default, direktori migration dianggap corrupt). Jalankan `up()` langsung,
 * dari root repo di Git Bash (tanpa catatan di knex_migrations; idempoten):
 *   node -r dotenv/config -r ts-node/register/transpile-only -e '
 *   const knex = require("knex")({ ...require("./src/knexfile.ts").default.development, pool: { min: 0, max: 1 } });
 *   knex.transaction(async (trx) => {
 *     for (const name of process.argv.slice(1)) {
 *       await require("./migrations/" + name).up(trx);
 *       console.log(name + ": OK");
 *     }
 *   }).catch((e) => { console.error("GAGAL:", e.message); process.exitCode = 1; }).finally(() => knex.destroy());
 *   ' 20261203000002_create_vjenismuatan.ts
 */
const VIEW = 'vjenismuatan';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT
      j.id,
      j.nama,
      j.keterangan,
      j.statusaktif,
      j.modifiedby,
      j.created_at,
      j.updated_at,
      p.text AS statusaktif_text,
      p.memo AS statusaktif_memo
    FROM jenismuatan j
    LEFT JOIN parameter p ON j.statusaktif = p.id
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${VIEW};`);
}
