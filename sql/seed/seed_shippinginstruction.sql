-- Data dummy untuk uji CRUD Shipping Instruction.
--
-- Masalah yang dijawab file ini: tombol PROSES di form SI memanggil
-- orderanheader/processshippingmuatan/:schedule_id, yang isinya
-- "SELECT ... FROM orderanmuatan WHERE schedule_id = ? GROUP BY daftarbl_id".
-- Di DB dev hampir semua jadwal kapal belum punya orderan muatan, jadi PROSES
-- balik kosong dan grid detail menulis NO ROWS DATA FOUND. Bukan bug program.
--
-- Yang dibuat:
--   1. Orderan muatan untuk 10 jadwal kapal terbaru yang belum punya muatan —
--      2 grup daftar BL x 2 muatan, jadi PROSES menghasilkan 2 baris detail
--      dengan 2 rincian masing-masing.
--   2. 3 shipping instruction lengkap (header + detail + rincian) dari jadwal
--      hasil poin 1, supaya EDIT / DELETE / cetak bisa langsung dicoba tanpa
--      harus ADD dulu.
--
-- Semua baris ditandai modifiedby = 'SEEDSI' dan DELETE di awal memakai tanda
-- itu, jadi file ini aman dijalankan berulang dan tidak menyentuh data asli.
-- Nomor buktinya memakai awalan 9 supaya tidak menabrak penomoran asli.
--
-- Jalankan: psql -h <host> -U <user> -d <db> -f sql/seed/seed_shippinginstruction.sql
-- Batalkan : sql/seed/rollback_shippinginstruction.sql

BEGIN;

DELETE FROM shippinginstructiondetailrincian WHERE modifiedby = 'SEEDSI';
DELETE FROM shippinginstructiondetail WHERE modifiedby = 'SEEDSI';
DELETE FROM shippinginstructionheader WHERE modifiedby = 'SEEDSI';
DELETE FROM orderanmuatan WHERE modifiedby = 'SEEDSI';

-- ── 1. Orderan muatan ──────────────────────────────────────────────────────
-- Kolom ber-FK (orderan_id, container_id, marketing_id, dst) TIDAK dikarang:
-- nilainya disalin dari satu baris orderanmuatan yang sudah ada, supaya semua
-- foreign key pasti valid tanpa perlu tahu isi tiap tabel master.
INSERT INTO orderanmuatan (
  id, nobukti, orderan_id, container_id, shipper_id, tujuankapal_id,
  marketing_id, keterangan, schedule_id, pelayarancontainer_id, jenismuatan_id,
  sandarkapal_id, nopolisi, nosp, nocontainer, noseal, lokasistuffing,
  nominalstuffing, emkl_id, asalmuatan, daftarbl_id, comodity, info,
  modifiedby, created_at, updated_at
)
SELECT
  cabang.kode || '-' || upper(public.get_uuid_v7()::text),
  '9' || (j.rn * 100 + bl.rn * 10 + m.i)::text || '/XII/MKT/SEED/26',
  contoh.orderan_id,
  contoh.container_id,
  contoh.shipper_id,
  contoh.tujuankapal_id,
  contoh.marketing_id,
  'SEED UJI SHIPPING INSTRUCTION',
  j.id,
  contoh.pelayarancontainer_id,
  contoh.jenismuatan_id,
  contoh.sandarkapal_id,
  'BK ' || (1000 + j.rn * 10 + m.i)::text || ' SEED',
  'SP-SEED-' || (j.rn * 100 + bl.rn * 10 + m.i)::text,
  'CONT' || lpad((j.rn * 100 + bl.rn * 10 + m.i)::text, 6, '0'),
  'SEAL' || lpad((j.rn * 100 + bl.rn * 10 + m.i)::text, 6, '0'),
  'GUDANG SEED',
  0,
  contoh.emkl_id,
  CASE bl.rn WHEN 1 THEN 'BELAWAN' ELSE 'MEDAN' END,
  bl.id,
  'GENERAL CARGO',
  'SEED UJI CRUD SHIPPING INSTRUCTION',
  'SEEDSI',
  now(),
  now()
FROM (
  SELECT
    s.id,
    row_number() OVER (ORDER BY s.tglberangkat DESC NULLS LAST, s.id) AS rn
  FROM schedulekapal s
  WHERE NOT EXISTS (
    SELECT 1 FROM orderanmuatan o WHERE o.schedule_id = s.id
  )
  ORDER BY s.tglberangkat DESC NULLS LAST, s.id
  LIMIT 10
) AS j
CROSS JOIN (
  -- dua daftar BL = dua grup = dua baris detail SI per jadwal
  SELECT id, row_number() OVER (ORDER BY id) AS rn
  FROM (
    SELECT DISTINCT daftarbl_id AS id
    FROM orderanmuatan
    WHERE daftarbl_id IS NOT NULL
  ) AS d
  LIMIT 2
) AS bl
CROSS JOIN generate_series(1, 2) AS m(i)
CROSS JOIN LATERAL (
  SELECT orderan_id, container_id, shipper_id, marketing_id,
         pelayarancontainer_id, jenismuatan_id, sandarkapal_id,
         emkl_id, tujuankapal_id
  FROM orderanmuatan
  WHERE orderan_id IS NOT NULL
  ORDER BY created_at DESC
  LIMIT 1
) AS contoh
CROSS JOIN LATERAL (
  SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02') AS kode
  FROM parameter
  WHERE grp = 'CABANG' AND subgrp = 'CABANG'
  LIMIT 1
) AS cabang;

-- ── 2. Shipping instruction lengkap ────────────────────────────────────────
-- Tiga jadwal pertama hasil seed di atas dibuatkan SI jadi, supaya EDIT,
-- DELETE dan cetak laporan bisa diuji tanpa harus ADD dulu.
INSERT INTO shippinginstructionheader (
  id, nobukti, tglbukti, schedule_id, statusformat, info,
  modifiedby, created_at, updated_at
)
SELECT
  cabang.kode || '-' || upper(public.get_uuid_v7()::text),
  'SI 900' || j.rn::text || '/XII/2026',
  DATE '2026-12-01' + (j.rn - 1)::int,
  j.schedule_id,
  (
    SELECT id FROM parameter
    WHERE grp = 'NOMOR SHIPPING INSTRUCTION'
      AND subgrp = 'NOMOR SHIPPING INSTRUCTION'
    LIMIT 1
  ),
  'SEED UJI CRUD SHIPPING INSTRUCTION',
  'SEEDSI',
  now(),
  now()
FROM (
  SELECT
    o.schedule_id,
    row_number() OVER (ORDER BY min(o.nobukti)) AS rn
  FROM orderanmuatan o
  WHERE o.modifiedby = 'SEEDSI'
  GROUP BY o.schedule_id
  ORDER BY min(o.nobukti)
  LIMIT 3
) AS j
CROSS JOIN LATERAL (
  SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02') AS kode
  FROM parameter
  WHERE grp = 'CABANG' AND subgrp = 'CABANG'
  LIMIT 1
) AS cabang;

-- Detail: satu baris per grup daftar BL, persis seperti hasil tombol PROSES.
INSERT INTO shippinginstructiondetail (
  id, nobukti, shippinginstructiondetail_nobukti, shippinginstruction_id,
  tglbukti, asalpelabuhan, keterangan, consignee, shipper, comodity,
  notifyparty, totalgw, statuspisahbl, emkl_id, containerpelayaran_id,
  tujuankapal_id, daftarbl_id, statusformat, info,
  modifiedby, created_at, updated_at
)
SELECT
  cabang.kode || '-' || upper(public.get_uuid_v7()::text),
  h.nobukti,
  lpad(g.rn::text, 4, '0') || '/TAS/SI/SEED/XII/2026',
  h.id,
  h.tglbukti,
  g.asalpelabuhan,
  'SEED UJI SHIPPING INSTRUCTION',
  'PT TAS',
  COALESCE(g.shipper_nama, 'SHIPPER SEED'),
  'GENERAL CARGO',
  'NOTIFY PARTY SEED',
  '1000',
  -- Sama dengan yang dipakai ShippingInstructionDetailService untuk baris
  -- baru: nilai "TIDAK" dari parameter DATA PENDUKUNG / ORDERANMUATAN.
  (
    SELECT (CASE WHEN p.memo IS JSON THEN p.memo::jsonb END) ->> 'NILAI TIDAK'
    FROM parameter p
    WHERE p.grp = 'DATA PENDUKUNG'
      AND p.subgrp = 'ORDERANMUATAN'
      AND p.text = 'PISAH BL'
    LIMIT 1
  ),
  g.emkl_id,
  g.pelayarancontainer_id,
  g.tujuankapal_id,
  g.daftarbl_id,
  (
    SELECT id FROM parameter
    WHERE grp = 'NOMOR SHIPPING INSTRUCTION DETAIL'
      AND subgrp = 'NOMOR SHIPPING INSTRUCTION DETAIL'
    LIMIT 1
  ),
  'SEED UJI CRUD SHIPPING INSTRUCTION',
  'SEEDSI',
  now(),
  now()
FROM shippinginstructionheader h
JOIN LATERAL (
  SELECT
    o.daftarbl_id,
    max(o.emkl_id) AS emkl_id,
    max(o.pelayarancontainer_id) AS pelayarancontainer_id,
    max(o.tujuankapal_id) AS tujuankapal_id,
    max(o.asalmuatan) AS asalpelabuhan,
    max(s.nama) AS shipper_nama,
    row_number() OVER (ORDER BY o.daftarbl_id) AS rn
  FROM orderanmuatan o
  LEFT JOIN shipper s ON s.id = o.shipper_id
  WHERE o.schedule_id = h.schedule_id
    AND o.modifiedby = 'SEEDSI'
  GROUP BY o.daftarbl_id
) AS g ON TRUE
CROSS JOIN LATERAL (
  SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02') AS kode
  FROM parameter
  WHERE grp = 'CABANG' AND subgrp = 'CABANG'
  LIMIT 1
) AS cabang
WHERE h.modifiedby = 'SEEDSI';

-- Rincian: satu baris per orderan muatan di grup daftar BL-nya.
INSERT INTO shippinginstructiondetailrincian (
  id, nobukti, shippinginstructiondetail_id,
  shippinginstructiondetail_nobukti, orderanmuatan_nobukti, comodity,
  keterangan, info, modifiedby, created_at, updated_at
)
SELECT
  cabang.kode || '-' || upper(public.get_uuid_v7()::text),
  d.nobukti,
  d.id,
  d.shippinginstructiondetail_nobukti,
  o.nobukti,
  'GENERAL CARGO',
  'SEED UJI SHIPPING INSTRUCTION',
  'SEED UJI CRUD SHIPPING INSTRUCTION',
  'SEEDSI',
  now(),
  now()
FROM shippinginstructiondetail d
JOIN shippinginstructionheader h ON h.id = d.shippinginstruction_id
JOIN orderanmuatan o
  ON o.schedule_id = h.schedule_id
 AND o.daftarbl_id = d.daftarbl_id
 AND o.modifiedby = 'SEEDSI'
CROSS JOIN LATERAL (
  SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02') AS kode
  FROM parameter
  WHERE grp = 'CABANG' AND subgrp = 'CABANG'
  LIMIT 1
) AS cabang
WHERE d.modifiedby = 'SEEDSI';

COMMIT;
