-- 500 booking orderan (header + muatan) untuk uji grid.
--
-- Semua baris ditandai modifiedby = 'SEED500' dan DELETE di awal memakai tanda
-- itu, jadi file ini aman dijalankan berulang dan tidak menyentuh data asli.
-- Nomor buktinya mulai dari 9001 supaya tidak menabrak penomoran asli.
--
-- Butuh master yang sudah terisi (container, shipper, tujuankapal, dst) dan
-- seed_trado.sql — nopolisi muatan diambil dari nama trado hasil seed itu,
-- karena lookup trado di form booking mengirim `nama`, bukan id.
--
-- Jalankan: psql -h <host> -U <user> -d <db> -f sql/seed/seed_bookingorderanmuatan.sql

BEGIN;

DELETE FROM statuspendukung WHERE modifiedby = 'SEED500';
DELETE FROM bookingorderanmuatan WHERE modifiedby = 'SEED500';
DELETE FROM bookingorderanheader WHERE modifiedby = 'SEED500';

-- ── Header ────────────────────────────────────────────────────────────────
-- orderan_nobukti punya FK ke orderanheader, jadi nomornya TIDAK boleh dikarang:
-- orderan yang sudah ada dipakai bergiliran.
WITH p_orderan AS (
  SELECT nobukti, row_number() OVER (ORDER BY nobukti) rn, count(*) OVER () n
  FROM orderanheader
)
INSERT INTO bookingorderanheader (
  id, nobukti, tglbukti, jenisorder_id, statusformat,
  orderan_nobukti, info, modifiedby, created_at, updated_at
)
SELECT
  (
    SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02')
    FROM parameter WHERE grp = 'CABANG' AND subgrp = 'CABANG' LIMIT 1
  ) || '-' || upper(public.get_uuid_v7()::text),
  'PRE' || (9000 + g.i)::text || '/XI/MKT/OK/26',
  DATE '2026-11-01' + ((g.i - 1) % 28),
  contoh.jenisorder_id,
  contoh.statusformat,
  o.nobukti,
  'SEED 500 DATA TES',
  'SEED500',
  now(),
  now()
FROM generate_series(1, 500) AS g(i)
JOIN p_orderan o ON o.rn = (g.i % o.n) + 1
CROSS JOIN (
  -- Jenis order & status format diambil dari booking yang sudah ada supaya
  -- barisnya lolos filter view yang sama dengan data asli.
  SELECT jenisorder_id, statusformat
  FROM bookingorderanheader
  WHERE jenisorder_id IS NOT NULL
  ORDER BY created_at DESC
  LIMIT 1
) AS contoh;

-- ── Muatan: satu per header ───────────────────────────────────────────────
WITH
kode AS (
  SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02') AS k
  FROM parameter WHERE grp = 'CABANG' AND subgrp = 'CABANG' LIMIT 1
),
h AS (
  SELECT id, nobukti, row_number() OVER (ORDER BY nobukti) AS rn
  FROM bookingorderanheader
  WHERE modifiedby = 'SEED500'
),
-- Tiap master dipotong jadi kolam kecil lalu dipilih bergiliran lewat modulo:
-- hasilnya tersebar rata dan deterministik (tidak berubah tiap dijalankan).
p_container AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM container ORDER BY nama LIMIT 25) x),
p_shipper AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM shipper ORDER BY nama LIMIT 25) x),
p_tujuan AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM tujuankapal ORDER BY nama LIMIT 25) x),
p_marketing AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM marketing ORDER BY nama LIMIT 25) x),
p_schedule AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM schedulekapal ORDER BY id LIMIT 25) x),
p_pelayaran AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM pelayaran ORDER BY nama LIMIT 25) x),
p_jenismuatan AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM jenismuatan ORDER BY nama LIMIT 25) x),
p_sandar AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM sandarkapal ORDER BY nama LIMIT 25) x),
p_emkl AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM emkl ORDER BY nama LIMIT 25) x),
p_daftarbl AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM daftarbl ORDER BY nama LIMIT 25) x),
p_harga AS (SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () n FROM (SELECT id FROM hargatrucking ORDER BY id LIMIT 25) x),
p_gandengan AS (SELECT nama, row_number() OVER (ORDER BY nama) rn, count(*) OVER () n FROM (SELECT nama FROM gandengan WHERE nama IS NOT NULL ORDER BY nama LIMIT 25) x),
p_trado AS (SELECT nama, row_number() OVER (ORDER BY nama) rn, count(*) OVER () n FROM (SELECT nama FROM trado WHERE modifiedby = 'SEED500' ORDER BY nama LIMIT 50) x)
INSERT INTO bookingorderanmuatan (
  id, bookingorderan_id, nobukti, container_id, shipper_id, tujuankapal_id,
  marketing_id, keterangan, schedule_id, pelayarancontainer_id, jenismuatan_id,
  sandarkapal_id, nopolisi, nosp, nocontainer, noseal, lokasistuffing,
  nominalstuffing, emkl_id, asalmuatan, daftarbl_id, comodity, gandengan,
  info, modifiedby, created_at, updated_at
)
SELECT
  kode.k || '-' || upper(public.get_uuid_v7()::text),
  h.id,
  h.nobukti,
  c.id, s.id, t.id, m.id,
  'MUATAN SEED ' || lpad(h.rn::text, 3, '0'),
  sc.id, pl.id, jm.id, sk.id,
  tr.nama,                                    -- nopolisi = nama trado
  'SP' || (9000 + h.rn)::text,
  'CONT' || lpad(h.rn::text, 7, '0'),
  'SEAL' || lpad(h.rn::text, 6, '0'),
  hg.id,                                      -- lokasistuffing = id hargatrucking
  ((h.rn % 10) + 1) * 250000,
  em.id,
  'BELAWAN',
  db.id,
  'GENERAL CARGO',
  gd.nama,                                    -- gandengan = nama gandengan
  'SEED 500 DATA TES',
  'SEED500',
  now(),
  now()
FROM h
CROSS JOIN kode
JOIN p_container c ON c.rn = (h.rn % c.n) + 1
JOIN p_shipper s ON s.rn = (h.rn % s.n) + 1
JOIN p_tujuan t ON t.rn = (h.rn % t.n) + 1
JOIN p_marketing m ON m.rn = (h.rn % m.n) + 1
JOIN p_schedule sc ON sc.rn = (h.rn % sc.n) + 1
JOIN p_pelayaran pl ON pl.rn = (h.rn % pl.n) + 1
JOIN p_jenismuatan jm ON jm.rn = (h.rn % jm.n) + 1
JOIN p_sandar sk ON sk.rn = (h.rn % sk.n) + 1
JOIN p_emkl em ON em.rn = (h.rn % em.n) + 1
JOIN p_daftarbl db ON db.rn = (h.rn % db.n) + 1
JOIN p_harga hg ON hg.rn = (h.rn % hg.n) + 1
JOIN p_gandengan gd ON gd.rn = (h.rn % gd.n) + 1
JOIN p_trado tr ON tr.rn = (h.rn % tr.n) + 1;

-- ── Status pendukung ──────────────────────────────────────────────────────
-- Grid & form membaca status ini lewat pivot (TRADO LUAR, PISAH BL, SOC, dst).
-- Tanpa barisnya kolom status kosong dan form membuka cabang yang salah.
--
-- TRADO LUAR sengaja 'TIDAK': itulah cabang yang memakai LookUp trado untuk
-- no polisi — sama dengan isi nopolisi hasil seed ini.
WITH
kode AS (
  SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02') AS k
  FROM parameter WHERE grp = 'CABANG' AND subgrp = 'CABANG' LIMIT 1
),
-- Nilai "tidak"-nya tidak dikarang: diambil dari pasangan kategori/nilai yang
-- sudah dipakai baris asli, jadi id parameternya dijamin yang benar.
nilai_kategori AS (
  SELECT DISTINCT ON (s.statusdatapendukung)
         s.statusdatapendukung AS kategori_id,
         s.statuspendukung AS nilai_id
  FROM statuspendukung s
  JOIN bookingorderanmuatan m ON s.transaksi_id = m.id
  JOIN parameter p1 ON s.statusdatapendukung = p1.id
  JOIN parameter p2 ON s.statuspendukung = p2.id
  WHERE m.modifiedby <> 'SEED500'
    AND p2.text IN ('TIDAK', 'NON APPROVAL')
    -- Kategori milik modul ini saja: ada parameter dengan teks yang sama di
    -- subgrp ORDERANMUATAN, dan baris lama memakai dua-duanya sehingga
    -- kategorinya bisa dobel.
    AND p1.grp = 'DATA PENDUKUNG'
    AND p1.subgrp = 'BOOKINGORDERANMUATAN'
  ORDER BY s.statusdatapendukung, s.created_at
)
INSERT INTO statuspendukung (
  id, statusdatapendukung, statuspendukung, transaksi_id,
  keterangan, info, modifiedby, created_at, updated_at
)
SELECT
  kode.k || '-' || upper(public.get_uuid_v7()::text),
  nk.kategori_id,
  nk.nilai_id,
  m.id,
  NULL,
  'SEED 500 DATA TES',
  'SEED500',
  now(),
  now()
FROM bookingorderanmuatan m
CROSS JOIN nilai_kategori nk
CROSS JOIN kode
WHERE m.modifiedby = 'SEED500';

COMMIT;

-- Pemeriksaan cepat: 500 header, 500 muatan, id unik, dan nopolisi terisi.
SELECT
  (SELECT count(*) FROM bookingorderanheader WHERE modifiedby = 'SEED500') AS header,
  (SELECT count(*) FROM bookingorderanmuatan WHERE modifiedby = 'SEED500') AS muatan,
  (SELECT count(DISTINCT id) FROM bookingorderanmuatan WHERE modifiedby = 'SEED500') AS muatan_id_unik,
  (SELECT count(*) FROM bookingorderanmuatan WHERE modifiedby = 'SEED500' AND nopolisi IS NOT NULL) AS ada_nopolisi;
