import type { Knex } from 'knex';

/**
 * Index tabel `daftarbank` (tabel sudah ada; migration create-nya bersintaks
 * SQL Server dan tidak pernah jalan di Postgres, jadi PK/index bisa tidak ada).
 *
 *  - nama, statusaktif, created_at, updated_at -> kolom sort/filter grid.
 *  - id (UNIQUE)            -> hanya bila tabel tidak punya primary key.
 *  - lower(trim(nama)) UNIQUE -> penjaga nama kembar antar request; hanya
 *    dibuat bila data lama tidak punya duplikat. Bila dilewati, bersihkan
 *    duplikatnya lalu buat index ini manual (lihat peringatan di log).
 *
 * Semua `IF NOT EXISTS` agar idempoten. Modul tetap jalan tanpa migration ini.
 */
const INDEXES: { name: string; column: string }[] = [
  { name: 'idx_daftarbank_nama', column: 'nama' },
  { name: 'idx_daftarbank_statusaktif', column: 'statusaktif' },
  { name: 'idx_daftarbank_created_at', column: 'created_at' },
  { name: 'idx_daftarbank_updated_at', column: 'updated_at' },
];

const UNIQUE_ID = 'idx_daftarbank_id';
const UNIQUE_NAMA = 'uq_daftarbank_nama_ci';

interface RawRows<T> {
  rows: T[];
}

async function hasPrimaryKey(knex: Knex): Promise<boolean> {
  const result: RawRows<{ found: number }> = await knex.raw(
    `SELECT 1 AS found FROM pg_index
      WHERE indrelid = to_regclass('daftarbank') AND indisprimary`,
  );
  return result.rows.length > 0;
}

async function countDuplicateNama(knex: Knex): Promise<number> {
  const result: RawRows<{ total: string }> = await knex.raw(
    `SELECT count(*) AS total FROM (
       SELECT lower(trim(nama)) FROM daftarbank
        WHERE nama IS NOT NULL
        GROUP BY 1 HAVING count(*) > 1
     ) d`,
  );
  return Number(result.rows[0]?.total ?? 0);
}

export async function up(knex: Knex): Promise<void> {
  for (const idx of INDEXES) {
    await knex.schema.raw(
      `CREATE INDEX IF NOT EXISTS ${idx.name} ON daftarbank (${idx.column});`,
    );
  }

  if (!(await hasPrimaryKey(knex))) {
    await knex.schema.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_ID} ON daftarbank (id);`,
    );
  }

  const duplicates = await countDuplicateNama(knex);
  if (duplicates === 0) {
    await knex.schema.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_NAMA} ON daftarbank (lower(trim(nama)));`,
    );
  } else {
    console.warn(
      `[daftarbank] ${UNIQUE_NAMA} TIDAK dibuat: ada ${duplicates} nama kembar ` +
        '(case-insensitive). Bersihkan lalu jalankan: ' +
        `CREATE UNIQUE INDEX ${UNIQUE_NAMA} ON daftarbank (lower(trim(nama)));`,
    );
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const name of [...INDEXES.map((i) => i.name), UNIQUE_ID, UNIQUE_NAMA]) {
    await knex.schema.raw(`DROP INDEX IF EXISTS ${name};`);
  }
}
