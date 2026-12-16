import type { Knex } from 'knex';

/**
 * Index tabel Pengembalian Kas Gantung (`pengembaliankasgantungheader`,
 * `pengembaliankasgantungdetail`). Opsional: modul tetap jalan tanpanya.
 *
 *  - header.tglbukti             -> filter periode grid (tglDari/tglSampai).
 *  - header.nobukti / bank_id    -> sort default grid & filter bank.
 *  - header.penerimaan_nobukti   -> pencarian bukti penerimaan pasangannya.
 *  - detail.nobukti              -> grid detail per bukti.
 *  - detail.pengembaliankasgantung_id -> sinkron/hapus detail per header.
 *  - detail.kasgantung_nobukti   -> hitung sisa kas gantung (modul kas gantung).
 *  - header.nobukti UNIQUE       -> penjaga terakhir nomor bukti kembar; hanya
 *    dibuat bila data lama tidak punya nomor kembar (lihat log).
 *
 * Index biasa sama dengan blok index di `sql/views/pengembaliankasgantung.sql`
 * yang dulu dijalankan manual, jadi `IF NOT EXISTS` membuatnya idempoten.
 * Knex CLI dan `npm run migrate:*` tidak bisa dipakai di DB ini; jalankan `up()`
 * langsung dari root repo, tanpa catatan di knex_migrations.
 */
const INDEXES: { name: string; table: string; columns: string }[] = [
  {
    name: 'idx_pengembaliankasgantungheader_tglbukti',
    table: 'pengembaliankasgantungheader',
    columns: 'tglbukti',
  },
  {
    name: 'idx_pengembaliankasgantungheader_nobukti',
    table: 'pengembaliankasgantungheader',
    columns: 'nobukti',
  },
  {
    name: 'idx_pengembaliankasgantungheader_bank_id',
    table: 'pengembaliankasgantungheader',
    columns: 'bank_id',
  },
  {
    name: 'idx_pengembaliankasgantungheader_penerimaan_nobukti',
    table: 'pengembaliankasgantungheader',
    columns: 'penerimaan_nobukti',
  },
  {
    name: 'idx_pengembaliankasgantungdetail_nobukti',
    table: 'pengembaliankasgantungdetail',
    columns: 'nobukti',
  },
  {
    name: 'idx_pengembaliankasgantungdetail_header_id',
    table: 'pengembaliankasgantungdetail',
    columns: 'pengembaliankasgantung_id',
  },
  {
    name: 'idx_pengembaliankasgantungdetail_kasgantung_nobukti',
    table: 'pengembaliankasgantungdetail',
    columns: 'kasgantung_nobukti',
  },
];

const UNIQUE_NOBUKTI = 'uq_pengembaliankasgantungheader_nobukti';

interface RawRows<T> {
  rows: T[];
}

async function countDuplicateNobukti(knex: Knex): Promise<number> {
  const result: RawRows<{ total: string }> = await knex.raw(
    `SELECT count(*) AS total FROM (
       SELECT nobukti FROM pengembaliankasgantungheader
       GROUP BY nobukti HAVING count(*) > 1
     ) d`,
  );
  return Number(result.rows[0]?.total ?? 0);
}

export async function up(knex: Knex): Promise<void> {
  for (const idx of INDEXES) {
    await knex.schema.raw(
      `CREATE INDEX IF NOT EXISTS ${idx.name} ON ${idx.table} (${idx.columns});`,
    );
  }

  const duplicates = await countDuplicateNobukti(knex);
  if (duplicates === 0) {
    await knex.schema.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_NOBUKTI} ON pengembaliankasgantungheader (nobukti);`,
    );
  } else {
    console.warn(
      `[pengembaliankasgantungheader] ${UNIQUE_NOBUKTI} TIDAK dibuat: ada ${duplicates} nobukti kembar. ` +
        'Bersihkan lalu jalankan: ' +
        `CREATE UNIQUE INDEX ${UNIQUE_NOBUKTI} ON pengembaliankasgantungheader (nobukti);`,
    );
  }
}

/**
 * Hanya menghapus unique index. Index biasa mungkin sudah ada sebelum migration
 * ini (dibuat manual dari sql/views/pengembaliankasgantung.sql), jadi dibiarkan.
 */
export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(`DROP INDEX IF EXISTS ${UNIQUE_NOBUKTI};`);
}
