import type { Knex } from 'knex';

/**
 * Tabel master `kodepajak` versi PostgreSQL.
 *
 * Migration lama `20260618000058_create_kodepajak.ts` bersintaks SQL Server
 * (`[dbo]`, `nvarchar(MAX)`, `getdate()`) dan tidak pernah jalan di Postgres,
 * jadi tabelnya belum ada. Kolom `info` dari skema lama sengaja tidak dibuat:
 * tidak dibaca maupun ditulis modul mana pun.
 *
 * Guard `hasTable` agar aman bila tabel ternyata sudah dibuat manual. Tabel
 * baru masih kosong, jadi unique index kode bisa langsung dibuat (penjaga
 * terakhir untuk kode kembar antar request).
 *
 * Jalankan hanya file ini, bukan migrate:latest (migration lama MSSQL ikut
 * dicoba dan gagal):
 *   npx knex migrate:up 20261123000001_create_kodepajak.ts --knexfile src/knexfile.ts
 */
const TABLE = 'kodepajak';

/** Kolom sort/filter grid. */
const INDEXES: { name: string; column: string }[] = [
  { name: 'idx_kodepajak_kode', column: 'kode' },
  { name: 'idx_kodepajak_statusaktif', column: 'statusaktif' },
  { name: 'idx_kodepajak_created_at', column: 'created_at' },
  { name: 'idx_kodepajak_updated_at', column: 'updated_at' },
];

const UNIQUE_KODE = 'uq_kodepajak_kode_ci';

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.string('id', 200).primary(); // <KODE CABANG>-<UUIDv7>, dari uuidV7()
      table.string('kode', 6).notNullable();
      table.text('keterangan').notNullable();
      table.string('statusaktif', 200).notNullable(); // id parameter STATUS AKTIF
      table.string('modifiedby', 200).notNullable().defaultTo('');
      table
        .timestamp('created_at', { useTz: false })
        .notNullable()
        .defaultTo(knex.fn.now());
      table
        .timestamp('updated_at', { useTz: false })
        .notNullable()
        .defaultTo(knex.fn.now());
    });
  }

  await knex.schema.raw(
    `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_KODE} ON ${TABLE} (lower(trim(kode)));`,
  );
  for (const idx of INDEXES) {
    await knex.schema.raw(
      `CREATE INDEX IF NOT EXISTS ${idx.name} ON ${TABLE} (${idx.column});`,
    );
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
