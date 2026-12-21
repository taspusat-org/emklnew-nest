import type { Knex } from 'knex';

/**
 * View `vtarifbiayaemkl`: sumber data grid, lookup, report, dan export modul
 * tarifbiayaemkl (`TarifbiayaemklService.source()`), yaitu tabel
 * `tarifbiayaemkl` + nama master (biaya EMKL, pelayaran, container, tujuan
 * kapal) + teks/memo STATUS AKTIF, ditambah riwayat tarif per kombinasi
 * (biaya, pelayaran, container, tujuan) yang diurutkan menurut `tglberlaku`:
 * - `tglberakhir`       : sehari sebelum tarif berikutnya mulai berlaku;
 * - `nominalsebelumnya` : nominal tarif sebelumnya;
 * - `selisih`, `persenkenaikan` : kenaikan terhadap tarif sebelumnya.
 *
 * View ini lebih dulu dibuat manual di database pengembangan (2026-12) tanpa
 * `statusaktif_memo`. Definisinya dipertahankan apa adanya (urutan & tipe
 * kolom sama), dan `statusaktif_memo` (badge status di grid) ditambahkan di
 * akhir. `CREATE OR REPLACE VIEW` menolak mengganti nama, urutan, atau tipe
 * kolom yang sudah ada; kolom baru cukup ditambah di akhir daftar.
 *
 * Sebelum migration ini dijalankan, GET /tarifbiayaemkl akan 500 (kolom
 * `statusaktif_memo` tidak ada). Knex CLI dan `npm run migrate:*` tidak bisa
 * dipakai di DB ini; jalankan `up()` langsung dari root repo, tanpa catatan di
 * knex_migrations (idempoten), sesudah `20261204000001_create_tarifbiayaemkl.ts`.
 */
const VIEW = 'vtarifbiayaemkl';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${VIEW} AS
    SELECT
      t.id,
      t.biayaemkl_id,
      be.nama AS biayaemkl_text,
      t.pelayaran_id,
      p.nama AS pelayaran_text,
      t.container_id,
      c.nama AS container_text,
      t.tujuankapal_id,
      tk.nama AS tujuankapal_text,
      t.tglberlaku,
      lead(t.tglberlaku) OVER w - 1 AS tglberakhir,
      t.nominal,
      lag(t.nominal) OVER w AS nominalsebelumnya,
      t.nominal - lag(t.nominal) OVER w AS selisih,
      round(
        100::numeric * (t.nominal - lag(t.nominal) OVER w)
          / NULLIF(lag(t.nominal) OVER w, 0::numeric),
        2
      ) AS persenkenaikan,
      t.keterangan,
      t.statusaktif,
      prm.text AS statusaktif_text,
      t.info,
      t.modifiedby,
      t.created_at,
      t.updated_at,
      prm.memo AS statusaktif_memo
    FROM tarifbiayaemkl t
    LEFT JOIN biayaemkl be ON be.id = t.biayaemkl_id
    LEFT JOIN pelayaran p ON p.id = t.pelayaran_id
    LEFT JOIN container c ON c.id = t.container_id
    LEFT JOIN tujuankapal tk ON tk.id = t.tujuankapal_id
    LEFT JOIN parameter prm ON prm.id = t.statusaktif
    WINDOW w AS (
      PARTITION BY t.biayaemkl_id, t.pelayaran_id, t.container_id, t.tujuankapal_id
      ORDER BY t.tglberlaku
    )
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${VIEW};`);
}
