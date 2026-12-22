-- 500 baris trado untuk uji grid & lookup.
--
-- Semua baris ditandai modifiedby = 'SEED500' dan DELETE di awal memakai
-- tanda itu, jadi file ini aman dijalankan berulang dan tidak pernah
-- menyentuh data asli.
--
-- Jalankan: psql -h <host> -U <user> -d <db> -f sql/seed/seed_trado.sql

BEGIN;

DELETE FROM trado WHERE modifiedby = 'SEED500';

INSERT INTO trado (
  id, nama, keterangan, statusaktif, info, modifiedby, created_at, updated_at
)
SELECT
  -- id mengikuti format aplikasi: <kode cabang>-<uuid v7 huruf besar>
  (
    SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02')
    FROM parameter WHERE grp = 'CABANG' AND subgrp = 'CABANG' LIMIT 1
  ) || '-' || upper(public.get_uuid_v7()::text),
  -- nopol: BK 1001 BA, BK 1002 CA, ... (nama inilah yang dipakai lookup trado
  -- di form booking orderan muatan, karena lookup-nya mengirim `nama`)
  'BK ' || (1000 + g.i)::text || ' '
    || chr(65 + (g.i % 26)) || chr(65 + ((g.i / 26) % 26)),
  'TRADO SEED ' || lpad(g.i::text, 3, '0'),
  (
    SELECT id FROM parameter
    WHERE grp = 'STATUS AKTIF' AND subgrp = 'STATUS AKTIF' AND text = 'AKTIF'
    LIMIT 1
  ),
  'SEED 500 DATA TES',
  'SEED500',
  now(),
  now()
FROM generate_series(1, 500) AS g(i);

COMMIT;

-- Pemeriksaan cepat: harus 500 baris dan 500 id unik.
SELECT count(*) AS baris, count(DISTINCT id) AS id_unik
FROM trado WHERE modifiedby = 'SEED500';
