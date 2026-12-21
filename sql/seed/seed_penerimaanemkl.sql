-- Data dummy PENERIMAAN EMKL (penerimaanemklheader + penerimaanemkldetail)
-- untuk menguji CRUD, sorting, posisi grid, laporan, dan export.
-- Semua baris ditandai modifiedby = 'SEEDPE' dan nomor bukti berawalan 'PE9'
-- supaya tidak menabrak penomoran asli. Pembatalnya: rollback_penerimaanemkl.sql
BEGIN;

DELETE FROM penerimaanemkldetail WHERE modifiedby = 'SEEDPE';
DELETE FROM penerimaanemklheader WHERE modifiedby = 'SEEDPE';
DELETE FROM pengeluaranemkldetail WHERE modifiedby = 'SEEDPE';
DELETE FROM pengeluaranemklheader WHERE modifiedby = 'SEEDPE';

-- 500 header: lebih dari satu window penuh grid (limit 50 x WINDOW_SIZE 5),
-- jadi scroll, buffering, dan lompat halaman ikut kena beban nyata.
WITH angka AS (
  SELECT generate_series(1, 500) AS i
), acuan AS (
  SELECT
    (SELECT id FROM bank ORDER BY nama LIMIT 1) AS bank1,
    (SELECT id FROM bank ORDER BY nama DESC LIMIT 1) AS bank2,
    (SELECT id FROM karyawan ORDER BY nama LIMIT 1) AS kar1,
    (SELECT id FROM karyawan ORDER BY nama DESC LIMIT 1) AS kar2,
    (SELECT id FROM penerimaanemkl WHERE nama = 'PENGEMBALIAN PINJAMAN EMKL' LIMIT 1) AS pe_id,
    (SELECT format FROM penerimaanemkl WHERE nama = 'PENGEMBALIAN PINJAMAN EMKL' LIMIT 1) AS pe_format,
    (SELECT nobukti FROM pengeluaranheader ORDER BY nobukti LIMIT 1) AS keluar_nobukti,
    (SELECT nobukti FROM hutangheader ORDER BY nobukti LIMIT 1) AS hutang_nobukti
)
INSERT INTO penerimaanemklheader (
  id, nobukti, tglbukti, tgljatuhtempo, keterangan,
  karyawan_id, bank_id, nowarkat, statusformat, penerimaanemkl_id,
  penerimaan_nobukti, pengeluaran_nobukti, hutang_nobukti, info,
  modifiedby, created_at, updated_at
)
SELECT
  public.get_uuid_v7(),
  'PE9' || LPAD(a.i::text, 3, '0') || '/SEED/26',
  -- disebar sepanjang 2026 supaya filter periode dan urutan tanggal ada isinya
  DATE '2026-01-05' + ((a.i - 1) % 350)::int,
  DATE '2026-01-05' + ((a.i - 1) % 350)::int + 30,
  'SEED PENERIMAAN EMKL BARIS ' || a.i,
  CASE WHEN a.i % 2 = 0 THEN r.kar1 ELSE r.kar2 END,
  CASE WHEN a.i % 3 = 0 THEN r.bank1 ELSE r.bank2 END,
  'WK' || LPAD(a.i::text, 5, '0'),
  r.pe_format,
  r.pe_id,
  -- NULL eksplisit: default kolomnya '' sedangkan FK-nya menolak '' karena
  -- tidak ada nobukti kosong di penerimaanheader.
  NULL,
  -- hanya sebagian yang punya pengeluaran supaya kolom link ikut teruji
  CASE WHEN a.i % 4 = 0 THEN r.keluar_nobukti ELSE NULL END,
  CASE WHEN a.i % 5 = 0 THEN r.hutang_nobukti ELSE NULL END,
  NULL,
  'SEEDPE',
  NOW() + (a.i || ' seconds')::interval,
  NOW() + (a.i || ' seconds')::interval
FROM angka a CROSS JOIN acuan r;

-- 2 detail per header.
INSERT INTO penerimaanemkldetail (
  id, penerimaanemklheader_id, nobukti, keterangan, nominal,
  penerimaanemkl_nobukti, pengeluaranemkl_nobukti, karyawan_id, info,
  modifiedby, created_at, updated_at
)
SELECT
  public.get_uuid_v7(),
  h.id,
  h.nobukti,
  'RINCIAN ' || d.n || ' DARI ' || h.nobukti,
  (d.n * 1250000)::numeric,
  h.nobukti,
  -- pengeluaranemklheader masih kosong, jadi NULL (bukan default '').
  NULL,
  h.karyawan_id,
  NULL,
  'SEEDPE',
  h.created_at,
  h.updated_at
FROM penerimaanemklheader h
CROSS JOIN (SELECT generate_series(1, 2) AS n) d
WHERE h.modifiedby = 'SEEDPE';

-- ------------------------------------------------------------------
-- PINJAMAN EMKL (pengeluaranemklheader + detail).
-- Dipakai form ADD "PENGEMBALIAN PINJAMAN EMKL": grid pinjaman yang belum
-- dibayar diambil dari sini. Tanpa baris ini gridnya kosong meski endpoint
-- sudah benar. Tanggalnya di Desember 2026 mengikuti periode default form.
-- ------------------------------------------------------------------
WITH angka AS (
  SELECT generate_series(1, 25) AS i
), acuan AS (
  SELECT
    (SELECT id FROM bank ORDER BY nama LIMIT 1) AS bank1,
    (SELECT id FROM karyawan ORDER BY nama LIMIT 1) AS kar1,
    (SELECT id FROM karyawan ORDER BY nama DESC LIMIT 1) AS kar2,
    (SELECT id FROM pengeluaranemkl WHERE nama = 'PINJAMAN EMKL' LIMIT 1) AS pj_id,
    (SELECT format FROM pengeluaranemkl WHERE nama = 'PINJAMAN EMKL' LIMIT 1) AS pj_format
)
INSERT INTO pengeluaranemklheader (
  id, nobukti, tglbukti, tgljatuhtempo, keterangan,
  karyawan_id, bank_id, nowarkat, statusformat, pengeluaranemkl_id,
  penerimaan_nobukti, pengeluaran_nobukti, hutang_nobukti, info,
  modifiedby, created_at, updated_at
)
SELECT
  public.get_uuid_v7(),
  'PJ9' || LPAD(a.i::text, 3, '0') || '/SEED/26',
  DATE '2026-12-01' + ((a.i - 1) % 25)::int,
  DATE '2026-12-01' + ((a.i - 1) % 25)::int + 30,
  'SEED PINJAMAN EMKL ' || a.i,
  CASE WHEN a.i % 2 = 0 THEN r.kar1 ELSE r.kar2 END,
  r.bank1,
  'WPJ' || LPAD(a.i::text, 5, '0'),
  r.pj_format,
  r.pj_id,
  -- kolom relasi: NULL eksplisit, default-nya '' dan ditolak FK
  NULL, NULL, NULL, NULL,
  'SEEDPE',
  NOW() + (a.i || ' seconds')::interval,
  NOW() + (a.i || ' seconds')::interval
FROM angka a CROSS JOIN acuan r;

INSERT INTO pengeluaranemkldetail (
  id, pengeluaranemklheader_id, nobukti, keterangan, nominal,
  pengeluaranemkl_nobukti, penerimaanemkl_nobukti, info,
  modifiedby, created_at, updated_at
)
SELECT
  public.get_uuid_v7(),
  h.id,
  h.nobukti,
  'RINCIAN PINJAMAN ' || h.nobukti,
  (1000000 + (ROW_NUMBER() OVER (ORDER BY h.nobukti)) * 250000)::numeric,
  NULL,
  NULL,
  NULL,
  'SEEDPE',
  h.created_at,
  h.updated_at
FROM pengeluaranemklheader h
WHERE h.modifiedby = 'SEEDPE';

COMMIT;
