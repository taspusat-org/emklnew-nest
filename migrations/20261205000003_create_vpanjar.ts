import type { Knex } from 'knex';

/**
 * View sumber data modul Panjar Biaya:
 *  - `vpanjarheader`       : `PanjarheaderService.source()` (grid, report,
 *    export). Tabel `panjarheader` + nama jenis order & biaya EMKL + `total`
 *    (SUM nominal detail; 0 bila belum ada detail).
 *  - `vpanjarmuatandetail` : `PanjarmuatandetailService.source()` (grid detail).
 *
 * Kedua view lebih dulu dibuat manual di database pengembangan. Versi manual
 * `vpanjarheader` menyaring periode & jenis order lewat setting sesi
 * (`current_setting('tas.panjar_*')`); filter itu kini dikerjakan service
 * dengan WHERE biasa, supaya grid dan export (yang mengalirkan baris di luar
 * transaksi) memakai filter yang sama. Urutan, nama, dan tipe kolom lama
 * dipertahankan; `total` ditambahkan di akhir (`CREATE OR REPLACE VIEW` menolak
 * mengganti nama/urutan/tipe kolom yang sudah ada).
 *
 * Sebelum migration ini dijalankan, GET /panjarheader akan 500 (kolom `total`
 * tidak ada). Knex CLI dan `npm run migrate:*` tidak bisa dipakai di DB ini;
 * jalankan `up()` langsung dari root repo, tanpa catatan di knex_migrations
 * (idempoten), sesudah `20261205000001_create_panjar_tables.ts`.
 */
const HEADER_VIEW = 'vpanjarheader';
const DETAIL_VIEW = 'vpanjarmuatandetail';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${HEADER_VIEW} AS
    SELECT
      u.id,
      u.nobukti,
      u.tglbukti,
      u.jenisorder_id,
      u.biayaemkl_id,
      u.keterangan,
      u.statusformat,
      u.info,
      u.modifiedby,
      u.created_at,
      u.updated_at,
      j.nama AS jenisorder_nama,
      b.nama AS biayaemkl_nama,
      COALESCE(
        (SELECT sum(d.nominal) FROM panjarmuatandetail d WHERE d.panjar_id = u.id),
        0::numeric
      ) AS total
    FROM panjarheader u
    LEFT JOIN jenisorder j ON j.id = u.jenisorder_id
    LEFT JOIN biayaemkl b ON b.id = u.biayaemkl_id
  `);

  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${DETAIL_VIEW} AS
    SELECT
      p.id,
      p.panjar_id,
      p.nobukti,
      p.orderanmuatan_nobukti,
      p.estimasi,
      p.nominal,
      p.keterangan,
      p.info,
      p.modifiedby,
      p.created_at,
      p.updated_at
    FROM panjarmuatandetail p
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${DETAIL_VIEW};`);
  await knex.schema.raw(`DROP VIEW IF EXISTS ${HEADER_VIEW};`);
}
