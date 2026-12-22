-- 500 baris userrole untuk uji grid, cetak & export User Role.
--
-- userrole itu tabel pivot dan layar User Role selalu menampilkan role milik
-- SATU user. Jadi 500 baris yang berguna bukan 500 pasangan acak, tapi 500
-- role yang menempel ke satu user — kalau tidak, gridnya tetap cuma 1 baris
-- per user dan layout banyak baris/multi-halaman tidak pernah teruji.
-- Karena tabel `role` cuma punya 5 baris, filenya ikut membuat 500 role dummy.
--
-- Role dummy ini TIDAK punya baris di `acl`, jadi tidak memberi izin apa pun
-- ke user tujuan. User tujuannya pun akun tes (username TES123), bukan admin.
--
-- Semua baris ditandai modifiedby = 'SEED500' dan DELETE di awal memakai
-- tanda itu, jadi file ini aman dijalankan berulang dan tidak pernah
-- menyentuh data asli. Role asli milik TES123 tetap utuh.
--
-- Jalankan: psql -h <host> -U <user> -d <db> -f sql/seed/seed_userrole.sql
-- Membatalkan: DELETE FROM userrole WHERE modifiedby='SEED500';
--              DELETE FROM role     WHERE modifiedby='SEED500';

BEGIN;

-- userrole lebih dulu: ia yang memegang FK ke role.
DELETE FROM userrole WHERE modifiedby = 'SEED500';
DELETE FROM role WHERE modifiedby = 'SEED500';

INSERT INTO role (
  id, rolename, statusaktif, modifiedby, created_at, updated_at
)
SELECT
  -- id mengikuti format aplikasi: <kode cabang>-<uuid v7 huruf besar>
  (
    SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02')
    FROM parameter WHERE grp = 'CABANG' AND subgrp = 'CABANG' LIMIT 1
  ) || '-' || upper(public.get_uuid_v7()::text),
  -- Huruf di depan nomor dibuat berputar A..Z supaya urutan abjad SENGAJA
  -- berbeda dari urutan insert: itu yang membuat sort & hitung posisi baris
  -- benar-benar teruji, bukan kebetulan cocok.
  'ROLE SEED ' || chr(65 + (g.i % 26)) || lpad(g.i::text, 3, '0'),
  (
    SELECT id FROM parameter
    WHERE grp = 'STATUS AKTIF' AND subgrp = 'STATUS AKTIF' AND text = 'AKTIF'
    LIMIT 1
  ),
  'SEED500',
  now(),
  now()
FROM generate_series(1, 500) AS g(i);

INSERT INTO userrole (
  id, user_id, role_id, modifiedby, created_at, updated_at
)
SELECT
  (
    SELECT COALESCE(memo::jsonb ->> 'KODE CABANG', '02')
    FROM parameter WHERE grp = 'CABANG' AND subgrp = 'CABANG' LIMIT 1
  ) || '-' || upper(public.get_uuid_v7()::text),
  u.id,
  r.id,
  'SEED500',
  now(),
  now()
FROM role r
CROSS JOIN (SELECT id FROM users WHERE username = 'TES123' LIMIT 1) AS u
WHERE r.modifiedby = 'SEED500';

-- Gagalkan transaksi kalau user tujuan tidak ada: tanpa ini CROSS JOIN di atas
-- cuma menghasilkan 0 baris dan seed-nya gagal tanpa suara.
DO $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM userrole WHERE modifiedby = 'SEED500';
  IF n <> 500 THEN
    RAISE EXCEPTION
      'seed userrole gagal: % baris, bukan 500 (apakah user TES123 ada?)', n;
  END IF;
END $$;

COMMIT;

-- Pemeriksaan cepat: harus 500 role seed, 500 baris pivot, dan satu user saja.
--
-- SELECT count(*) FROM role WHERE modifiedby = 'SEED500';
-- SELECT count(*), count(DISTINCT user_id)
--   FROM userrole WHERE modifiedby = 'SEED500';
-- SELECT user_nama, count(*) FROM vuserrole GROUP BY user_nama ORDER BY 2 DESC;
