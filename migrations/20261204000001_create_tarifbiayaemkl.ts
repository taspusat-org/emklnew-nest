import type { Knex } from 'knex';

/**
 * Tabel `tarifbiayaemkl`: tarif komponen biaya EMKL per pelayaran, container,
 * dan tujuan kapal, berlaku mulai `tglberlaku`. Baris berikutnya dengan
 * kombinasi yang sama mengakhiri baris sebelumnya (lihat view
 * `vtarifbiayaemkl`, kolom `tglberakhir`).
 *
 * Tabel ini lebih dulu dibuat manual di database pengembangan (2026-12); DDL di
 * bawah adalah salinannya (kolom, constraint, index, komentar) supaya database
 * lain disiapkan dengan cara yang sama. Bila tabel sudah ada, migration ini
 * tidak melakukan apa pun.
 *
 * Catatan: di DB pelayaran_id, container_id, dan tujuankapal_id boleh NULL
 * (komentar kolom: NULL = berlaku untuk semua). Modul aplikasi
 * (`src/modules/tarifbiayaemkl`) mewajibkan keempat id diisi; aturan itu
 * sengaja hanya di aplikasi, tabel tidak diubah.
 *
 * Knex CLI dan `npm run migrate:*` tidak bisa dipakai di DB ini
 * (`knex_migrations.id` tanpa default, direktori migration dianggap corrupt).
 * Jalankan `up()` langsung dari root repo, tanpa catatan di knex_migrations,
 * bersama migration view `20261204000002_create_vtarifbiayaemkl.ts`.
 */
const TABLE = 'tarifbiayaemkl';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(TABLE)) {
    console.log(`${TABLE}: tabel sudah ada, dilewati.`);
    return;
  }

  await knex.schema.raw(`
    CREATE TABLE ${TABLE} (
      id text NOT NULL,
      biayaemkl_id text NOT NULL,
      pelayaran_id text,
      container_id text,
      tujuankapal_id text,
      tglberlaku date NOT NULL,
      nominal numeric(18,2) NOT NULL,
      keterangan text,
      statusaktif text,
      info text,
      modifiedby text NOT NULL DEFAULT ''::text,
      created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT pk_tarifbiayaemkl PRIMARY KEY (id),
      CONSTRAINT uq_tarifbiayaemkl UNIQUE NULLS NOT DISTINCT
        (biayaemkl_id, pelayaran_id, container_id, tujuankapal_id, tglberlaku),
      CONSTRAINT ck_tarifbiayaemkl_nominal CHECK (nominal >= 0::numeric),
      CONSTRAINT fk_tarifbiayaemkl_biayaemkl
        FOREIGN KEY (biayaemkl_id) REFERENCES biayaemkl(id),
      CONSTRAINT fk_tarifbiayaemkl_pelayaran
        FOREIGN KEY (pelayaran_id) REFERENCES pelayaran(id),
      CONSTRAINT fk_tarifbiayaemkl_container
        FOREIGN KEY (container_id) REFERENCES container(id),
      CONSTRAINT fk_tarifbiayaemkl_tujuankapal
        FOREIGN KEY (tujuankapal_id) REFERENCES tujuankapal(id),
      CONSTRAINT fk_tarifbiayaemkl_statusaktif
        FOREIGN KEY (statusaktif) REFERENCES parameter(id)
    )
  `);
  await knex.schema.raw(
    `CREATE INDEX IF NOT EXISTS ix_tarifbiayaemkl_cari ON ${TABLE} (biayaemkl_id, tglberlaku DESC)`,
  );
  await knex.schema.raw(
    `CREATE INDEX IF NOT EXISTS ix_tarifbiayaemkl_tgl ON ${TABLE} (tglberlaku DESC)`,
  );
  await knex.schema.raw(
    `COMMENT ON TABLE ${TABLE} IS 'Tarif biaya EMKL per pelayaran/container/tujuan, berlaku mulai tglberlaku.'`,
  );
  await knex.schema.raw(
    `COMMENT ON COLUMN ${TABLE}.pelayaran_id IS 'NULL = berlaku untuk semua pelayaran; nilai spesifik menang saat pencarian.'`,
  );
  await knex.schema.raw(
    `COMMENT ON COLUMN ${TABLE}.tglberlaku IS 'Mulai berlaku. Baris berikutnya dengan kombinasi sama otomatis mengakhiri baris ini.'`,
  );
}

/** Menolak menghapus tabel yang sudah berisi data (tarif tidak bisa dipulihkan). */
export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) return;
  const row = await knex(TABLE).count('* as n').first();
  if (Number(row?.n ?? 0) > 0) {
    throw new Error(`${TABLE} berisi data; tabel tidak dihapus.`);
  }
  // Gagal bila view vtarifbiayaemkl masih ada: jalankan down() migration view dulu.
  await knex.schema.raw(`DROP TABLE ${TABLE}`);
}
