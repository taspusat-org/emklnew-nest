import type { Knex } from 'knex';

/**
 * Perbaiki FK `pengembaliankasgantungdetail.penerimaandetail_id`.
 *
 * FK hasil impor skema lama (`FK_pengembaliankasgantungdetail_penerimaandetail_id_penerimaane`,
 * NOT VALID) menunjuk ke `penerimaanemkldetail(id)`, padahal modul Pengembalian
 * Kas Gantung memasangkan setiap rincian dengan baris `penerimaandetail` milik
 * bukti penerimaan pasangannya (`penerimaandetail.pengembaliankasgantung_nobukti`,
 * `PenerimaanheaderService`). Akibatnya setiap simpan pengembalian gagal 23503.
 *
 * FK pengganti menunjuk ke `penerimaandetail(id)` dengan ON DELETE SET NULL:
 * saat edit, `PenerimaanheaderService.update` menghapus baris penerimaandetail
 * milik kas gantung yang dikeluarkan SEBELUM rincian pengembalian disinkronkan,
 * jadi rujukan sementara harus boleh menjadi NULL. NOT VALID seperti FK impor
 * lainnya: baris lama tidak diperiksa ulang (per 2026-12-16 semuanya NULL).
 *
 * Idempoten. Knex CLI dan `npm run migrate:*` tidak bisa dipakai di DB ini;
 * jalankan `up()` langsung dari root repo, tanpa catatan di knex_migrations.
 */
const OLD_FK =
  'FK_pengembaliankasgantungdetail_penerimaandetail_id_penerimaane';
const NEW_FK = 'fk_pengembaliankasgantungdetail_penerimaandetail';

interface RawRows<T> {
  rows: T[];
}

async function constraintExists(knex: Knex, name: string): Promise<boolean> {
  const result: RawRows<{ found: number }> = await knex.raw(
    `SELECT 1 AS found FROM pg_constraint
      WHERE conname = ? AND conrelid = 'pengembaliankasgantungdetail'::regclass`,
    [name],
  );
  return result.rows.length > 0;
}

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(
    `ALTER TABLE pengembaliankasgantungdetail DROP CONSTRAINT IF EXISTS "${OLD_FK}";`,
  );
  if (!(await constraintExists(knex, NEW_FK))) {
    await knex.schema.raw(
      `ALTER TABLE pengembaliankasgantungdetail
         ADD CONSTRAINT ${NEW_FK}
         FOREIGN KEY (penerimaandetail_id) REFERENCES penerimaandetail (id)
         ON DELETE SET NULL NOT VALID;`,
    );
  }
}

/** Kembali ke FK lama (ke penerimaanemkldetail), juga NOT VALID. */
export async function down(knex: Knex): Promise<void> {
  await knex.schema.raw(
    `ALTER TABLE pengembaliankasgantungdetail DROP CONSTRAINT IF EXISTS ${NEW_FK};`,
  );
  if (!(await constraintExists(knex, OLD_FK))) {
    await knex.schema.raw(
      `ALTER TABLE pengembaliankasgantungdetail
         ADD CONSTRAINT "${OLD_FK}"
         FOREIGN KEY (penerimaandetail_id) REFERENCES penerimaanemkldetail (id)
         NOT VALID;`,
    );
  }
}
