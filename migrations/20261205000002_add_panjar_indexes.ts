import type { Knex } from 'knex';

/**
 * Index tabel Panjar Biaya (`panjarheader`, `panjarmuatandetail`).
 *
 *  - panjarheader.tglbukti           -> filter periode grid (tglDari/tglSampai).
 *  - panjarmuatandetail (panjar_id, id) -> grid detail per header + urutan.
 *  - panjarmuatandetail.orderanmuatan_nobukti -> pencarian pemakaian nomor
 *    orderan (validasi & cek referensi dari modul orderan).
 *  - panjarheader.nobukti UNIQUE     -> penjaga terakhir nomor bukti kembar;
 *    hanya dibuat bila data lama tidak punya nomor kembar (lihat log).
 *
 * Dua index pertama sudah ada di database pengembangan (dibuat manual);
 * `IF NOT EXISTS` membuatnya idempoten. Modul tetap jalan tanpa migration ini.
 */
const INDEXES: { name: string; table: string; columns: string }[] = [
  {
    name: 'idx_panjarheader_tglbukti',
    table: 'panjarheader',
    columns: 'tglbukti',
  },
  {
    name: 'idx_panjarmuatandetail_panjar_id_id',
    table: 'panjarmuatandetail',
    columns: 'panjar_id, id',
  },
  {
    name: 'idx_panjarmuatandetail_orderanmuatan_nobukti',
    table: 'panjarmuatandetail',
    columns: 'orderanmuatan_nobukti',
  },
];

const UNIQUE_NOBUKTI = 'uq_panjarheader_nobukti';

interface RawRows<T> {
  rows: T[];
}

async function countDuplicateNobukti(knex: Knex): Promise<number> {
  const result: RawRows<{ total: string }> = await knex.raw(
    `SELECT count(*) AS total FROM (
       SELECT nobukti FROM panjarheader GROUP BY nobukti HAVING count(*) > 1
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
      `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_NOBUKTI} ON panjarheader (nobukti);`,
    );
  } else {
    console.warn(
      `[panjarheader] ${UNIQUE_NOBUKTI} TIDAK dibuat: ada ${duplicates} nobukti kembar. ` +
        'Bersihkan lalu jalankan: ' +
        `CREATE UNIQUE INDEX ${UNIQUE_NOBUKTI} ON panjarheader (nobukti);`,
    );
  }
}

/**
 * Hanya menghapus index yang dibuat migration ini. Dua index pertama sudah ada
 * sebelum migration ini (dibuat manual) dan tetap dibiarkan.
 */
export async function down(knex: Knex): Promise<void> {
  for (const name of [
    'idx_panjarmuatandetail_orderanmuatan_nobukti',
    UNIQUE_NOBUKTI,
  ]) {
    await knex.schema.raw(`DROP INDEX IF EXISTS ${name};`);
  }
}
