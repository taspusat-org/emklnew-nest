import type { Knex } from 'knex';

/**
 * Index tabel `statusjob` (opsional — modul tetap jalan tanpanya; hanya
 * performa).
 *
 *  - (tglstatus, jenisorder_id, statusjob) -> grid header: pengelompokan &
 *    filter periode; juga membaca/menghapus satu kelompok.
 *  - (statusjob, job)                      -> cek "job sudah punya status ini"
 *    dan pencarian status job per orderan.
 *
 * Sengaja tidak ada unique index: data lama boleh berisi pasangan
 * (statusjob, job) kembar, dan aturan "satu job satu kali per status" dijaga
 * service. Seluruh index idempoten (`IF NOT EXISTS`).
 */
const INDEXES: { name: string; columns: string }[] = [
  {
    name: 'idx_statusjob_tglstatus_jenisorder_statusjob',
    columns: 'tglstatus, jenisorder_id, statusjob',
  },
  { name: 'idx_statusjob_statusjob_job', columns: 'statusjob, job' },
];

export async function up(knex: Knex): Promise<void> {
  for (const idx of INDEXES) {
    await knex.schema.raw(
      `CREATE INDEX IF NOT EXISTS ${idx.name} ON statusjob (${idx.columns});`,
    );
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const idx of INDEXES) {
    await knex.schema.raw(`DROP INDEX IF EXISTS ${idx.name};`);
  }
}
