import type { Knex } from 'knex';

/**
 * karyawan.karyawan_id berisi id karyawan di DB HR (MSSQL, server terpisah),
 * bukan id tabel karyawan lokal. FK bawaan konversi MSSQL ini menolak setiap
 * id HR yang dipilih lewat LookUp. Integritasnya tidak bisa dijaga FK lintas
 * server, jadi constraint dibuang.
 *
 * Jalankan hanya file ini (migration lama MSSQL ikut gagal di migrate:latest):
 *   npx knex migrate:up 20261204000001_drop_fk_karyawan_karyawan_id.ts --knexfile src/knexfile.ts
 */
const FK = 'FK_karyawan_karyawan_id_karyawan';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.raw(
    `ALTER TABLE karyawan DROP CONSTRAINT IF EXISTS "${FK}"`,
  );
}

export async function down(knex: Knex): Promise<void> {
  // NOT VALID seperti aslinya: baris lama (karyawan_id = '0') tidak lolos cek.
  await knex.schema.raw(
    `ALTER TABLE karyawan ADD CONSTRAINT "${FK}" FOREIGN KEY (karyawan_id) REFERENCES karyawan(id) NOT VALID`,
  );
}
