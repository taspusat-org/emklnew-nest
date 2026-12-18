import type { Knex } from 'knex';

/**
 * View sumber data modul Pengembalian Kas Gantung:
 *  - `vpengembaliankasgantungheader` : `PengembaliankasgantungheaderService
 *    .source()` (grid, findOne, report, export). Tabel header + nama relasi,
 *    bank, coa kas masuk, alat bayar, format nomor, dan `link` ke bukti
 *    penerimaan pasangannya.
 *  - `vpengembaliankasgantungdetail` : `PengembaliankasgantungdetailService
 *    .source()` (grid detail, form edit, report, export). Tabel detail +
 *    keterangan/tanggal bukti kas gantung dan `link`-nya.
 *
 * Kedua view lebih dulu dibuat manual dari `sql/views/pengembaliankasgantung.sql`.
 * Versi manual menyaring periode, bank, dan nomor bukti lewat setting sesi
 * (`current_setting('tas.pengembaliankasgantung_*')`), sehingga GET harus
 * membuka transaksi. Filter itu kini dikerjakan service dengan WHERE biasa
 * (predikat di kolom tabel header diturunkan planner ke bawah LEFT JOIN), jadi
 * grid, report, dan export memakai filter yang sama di dalam maupun di luar
 * transaksi. Nama dan urutan kolom dipertahankan; yang berubah hanya `link`:
 *  - header: `/dashboard/penerimaan?nobukti=` (grid penerimaan membaca
 *    `nobukti`, bukan `penerimaan_nobukti`);
 *  - detail: `/dashboard/kas-gantung` (route `kasgantung` tidak ada).
 *
 * DROP + CREATE (bukan CREATE OR REPLACE): susunan kolom view manual di setiap
 * database tidak bisa dipastikan, dan CREATE OR REPLACE menolak mengganti
 * nama/urutan/tipe kolom. Tidak ada objek lain yang bergantung pada kedua view
 * ini; bila ada, DROP gagal dan seluruh transaksi dibatalkan.
 *
 * Knex CLI dan `npm run migrate:*` tidak bisa dipakai di DB ini; jalankan `up()`
 * langsung dari root repo, tanpa catatan di knex_migrations (idempoten).
 */
const HEADER_VIEW = 'vpengembaliankasgantungheader';
const DETAIL_VIEW = 'vpengembaliankasgantungdetail';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${HEADER_VIEW};`);
  await knex.schema.raw(`
    CREATE VIEW ${HEADER_VIEW} AS
    SELECT
      u.id,
      u.nobukti,
      u.tglbukti,
      u.keterangan,
      u.bank_id,
      u.penerimaan_nobukti,
      u.coakasmasuk,
      u.relasi_id,
      u.alatbayar_id,
      u.statusformat,
      u.info,
      u.modifiedby,
      u.created_at,
      u.updated_at,
      r.nama AS relasi_text,
      b.nama AS bank_text,
      ap.keterangancoa AS coakasmasuk_text,
      ab.nama AS alatbayar_text,
      sf.text AS statusformat_text,
      CASE
        WHEN NULLIF(u.penerimaan_nobukti, '') IS NULL THEN NULL
        ELSE '<a target="_blank" className="link-color" href="/dashboard/penerimaan'
             || CHR(63) || 'nobukti=' || u.penerimaan_nobukti
             || '"><HighlightWrapper value="' || u.penerimaan_nobukti || '" /></a>'
      END AS link
    FROM pengembaliankasgantungheader u
    LEFT JOIN relasi r ON u.relasi_id = r.id
    LEFT JOIN bank b ON u.bank_id = b.id
    -- coakasmasuk menyimpan NOMOR coa (dari bank.coa), bukan akunpusat.id.
    LEFT JOIN akunpusat ap ON u.coakasmasuk = ap.coa
    LEFT JOIN alatbayar ab ON u.alatbayar_id = ab.id
    LEFT JOIN parameter sf ON u.statusformat = sf.id
  `);

  await knex.schema.raw(`DROP VIEW IF EXISTS ${DETAIL_VIEW};`);
  await knex.schema.raw(`
    CREATE VIEW ${DETAIL_VIEW} AS
    SELECT
      p.id,
      p.pengembaliankasgantung_id,
      p.nobukti,
      p.kasgantung_nobukti,
      p.keterangan,
      p.nominal,
      p.penerimaandetail_id,
      p.info,
      p.modifiedby,
      p.created_at,
      p.updated_at,
      kg.keterangan AS kasgantung_keterangan,
      kg.tglbukti AS kasgantung_tglbukti,
      '<a target="_blank" className="link-color" href="/dashboard/kas-gantung'
        || CHR(63) || 'nobukti=' || p.kasgantung_nobukti
        || '"><HighlightWrapper value="' || p.kasgantung_nobukti || '" /></a>' AS link
    FROM pengembaliankasgantungdetail p
    LEFT JOIN kasgantungheader kg ON p.kasgantung_nobukti = kg.nobukti
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${DETAIL_VIEW};`);
  await knex.schema.raw(`DROP VIEW IF EXISTS ${HEADER_VIEW};`);
}
