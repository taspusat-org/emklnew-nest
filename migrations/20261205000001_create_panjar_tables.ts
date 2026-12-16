import type { Knex } from 'knex';

/**
 * Tabel transaksi Panjar Biaya: `panjarheader` (satu bukti panjar) dan
 * `panjarmuatandetail` (rincian per Job / Orderan Muatan).
 *
 * Kedua tabel sudah ada di database pengembangan (dikonversi dari SQL Server);
 * migration lama `20260618000080/81` bersintaks SQL Server dan tidak bisa
 * jalan di PostgreSQL. DDL di bawah adalah salinan kolom tabel PG yang ada,
 * supaya database lain disiapkan dengan cara yang sama. Bila tabel sudah ada,
 * migration ini tidak melakukan apa pun (tabel lama tidak diubah).
 *
 * - Total header TIDAK disimpan: dihitung di view `vpanjarheader` (kolom
 *   `total` = SUM(detail.nominal)), lihat `20261205000003_create_vpanjar.ts`.
 * - `orderanmuatan_nobukti` sengaja tanpa FK: FK ke `orderanmuatan(nobukti)`
 *   butuh unique index di kolom itu, yang belum tentu ada di database lain.
 *   Keberadaan nomor orderan divalidasi di PanjarmuatandetailService.
 *
 * Knex CLI dan `npm run migrate:*` tidak bisa dipakai di DB ini
 * (`knex_migrations.id` tanpa default, direktori migration dianggap corrupt).
 * Jalankan `up()` langsung dari root repo, tanpa catatan di knex_migrations,
 * bersama `20261205000002_add_panjar_indexes.ts` dan
 * `20261205000003_create_vpanjar.ts`.
 */
const HEADER = 'panjarheader';
const DETAIL = 'panjarmuatandetail';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(HEADER)) {
    console.log(`${HEADER}: tabel sudah ada, dilewati.`);
  } else {
    await knex.schema.raw(`
      CREATE TABLE ${HEADER} (
        nobukti text NOT NULL DEFAULT ''::text,
        tglbukti timestamp with time zone,
        jenisorder_id text,
        biayaemkl_id text,
        keterangan text,
        statusformat text,
        info text,
        modifiedby text NOT NULL DEFAULT ''::text,
        created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
        id text NOT NULL,
        CONSTRAINT pk_panjarheader PRIMARY KEY (id),
        CONSTRAINT fk_panjarheader_jenisorder_id_jenisorderan
          FOREIGN KEY (jenisorder_id) REFERENCES jenisorder(id),
        CONSTRAINT fk_panjarheader_biayaemkl_id_biayaemkl
          FOREIGN KEY (biayaemkl_id) REFERENCES biayaemkl(id),
        CONSTRAINT fk_panjarheader_statusformat_parameter
          FOREIGN KEY (statusformat) REFERENCES parameter(id)
      )
    `);
  }

  if (await knex.schema.hasTable(DETAIL)) {
    console.log(`${DETAIL}: tabel sudah ada, dilewati.`);
  } else {
    await knex.schema.raw(`
      CREATE TABLE ${DETAIL} (
        nobukti text NOT NULL DEFAULT ''::text,
        panjar_id text,
        orderanmuatan_nobukti text NOT NULL DEFAULT ''::text,
        estimasi numeric,
        nominal numeric,
        keterangan text,
        info text,
        modifiedby text NOT NULL DEFAULT ''::text,
        created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
        id text NOT NULL,
        CONSTRAINT pk_panjarmuatandetail PRIMARY KEY (id),
        CONSTRAINT fk_panjarmuatandetail_panjar_id_panjarheader
          FOREIGN KEY (panjar_id) REFERENCES ${HEADER}(id) ON DELETE CASCADE
      )
    `);
  }
}

/**
 * Menolak menghapus tabel yang sudah berisi data (transaksi tidak bisa
 * dipulihkan). Tabel kosong boleh dihapus.
 */
export async function down(knex: Knex): Promise<void> {
  for (const table of [DETAIL, HEADER]) {
    if (!(await knex.schema.hasTable(table))) continue;
    const row = await knex(table).count('* as total').first();
    if (Number(row?.total ?? 0) > 0) {
      throw new Error(
        `${table} berisi data; hapus tabel secara manual bila memang perlu.`,
      );
    }
  }
  await knex.schema.raw(`DROP VIEW IF EXISTS vpanjarmuatandetail;`);
  await knex.schema.raw(`DROP VIEW IF EXISTS vpanjarheader;`);
  await knex.schema.dropTableIfExists(DETAIL);
  await knex.schema.dropTableIfExists(HEADER);
}
