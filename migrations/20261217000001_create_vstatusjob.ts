import type { Knex } from 'knex';

/**
 * View sumber data modul Status Job:
 *  - `vstatusjobgrup` : `StatusjobService.sourceGrup()` (grid header). Satu
 *    baris per kelompok (tglstatus, jenisorder_id, statusjob). `id` kelompok =
 *    'YYYY-MM-DD|<jenisorder_id>|<statusjob>' — dipakai sebagai kunci baris
 *    grid dan kunci `locks.tableid`.
 *  - `vstatusjob`     : `StatusjobService.source()` (grid detail, report,
 *    export). Satu baris per job, lengkap dengan data orderan muatan, shipper,
 *    lokasi stuffing, nama jenis order, dan nama/grup status.
 *
 * Tabel `statusjob` menyimpan dua jenis status: status yang diinput user
 * (grp 'DATA STATUS JOB': MASUK GUDANG, TURUN DEPO, ...) dan status yang
 * ditulis sistem saat approval orderan (grp 'STATUS JOB': TGL BOOKING).
 * Keduanya masuk view; yang boleh ditampilkan/diubah dari layar Status Job
 * disaring service lewat kolom `statusjob_grp`.
 *
 * Kolom tabel diambil dari katalog PG (`information_schema`), bukan dari
 * `20260618000113_create_statusjob.ts` (sintaks SQL Server).
 *
 * Sebelum migration ini dijalankan, GET /statusjob akan 500. Knex CLI dan
 * `npm run migrate:*` tidak bisa dipakai di DB ini; jalankan `up()` langsung
 * dari root repo, tanpa catatan di knex_migrations (idempoten).
 */
const GROUP_VIEW = 'vstatusjobgrup';
const DETAIL_VIEW = 'vstatusjob';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${GROUP_VIEW} AS
    SELECT
      concat_ws('|', to_char(s.tglstatus, 'YYYY-MM-DD'), s.jenisorder_id, s.statusjob) AS id,
      s.tglstatus,
      s.jenisorder_id,
      j.nama AS jenisorder_nama,
      s.statusjob,
      p.grp AS statusjob_grp,
      p.text AS statusjob_nama
    FROM statusjob s
    LEFT JOIN parameter p ON p.id = s.statusjob
    LEFT JOIN jenisorder j ON j.id = s.jenisorder_id
    WHERE s.tglstatus IS NOT NULL
      AND s.jenisorder_id IS NOT NULL
      AND s.statusjob IS NOT NULL
    GROUP BY s.tglstatus, s.jenisorder_id, j.nama, s.statusjob, p.grp, p.text
  `);

  await knex.schema.raw(`
    CREATE OR REPLACE VIEW ${DETAIL_VIEW} AS
    SELECT
      u.id,
      u.statusjob,
      u.job,
      u.tglstatus,
      u.keterangan,
      u.jenisorder_id,
      u.modifiedby,
      u.created_at, -- mentah: diformat to_char saat select, sort tetap urutan waktu
      u.updated_at,
      p.grp AS statusjob_grp,
      p.text AS statusjob_nama,
      j.nama AS jenisorder_nama,
      c.nobukti AS job_nama,
      d.tglbukti AS tglorder,
      c.nocontainer,
      c.noseal,
      c.shipper_id,
      e.nama AS shipper_nama,
      c.nosp,
      c.lokasistuffing,
      f.keterangan AS lokasistuffing_nama
    FROM statusjob u
    LEFT JOIN parameter p ON p.id = u.statusjob
    LEFT JOIN jenisorder j ON j.id = u.jenisorder_id
    LEFT JOIN orderanmuatan c ON c.id = u.job
    LEFT JOIN orderanheader d ON d.id = c.orderan_id
    LEFT JOIN shipper e ON e.id = c.shipper_id
    LEFT JOIN hargatrucking f ON f.id = c.lokasistuffing
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP VIEW IF EXISTS ${DETAIL_VIEW};`);
  await knex.schema.raw(`DROP VIEW IF EXISTS ${GROUP_VIEW};`);
}
