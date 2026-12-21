-- Daftarkan modul SHIPPER PROSPEK di sidebar + beri akses ke role yang sudah
-- punya akses menu JENIS-PROSES-FEE.
--
-- Prasyarat: ACO kelas 'SHIPPER-PROSPEK' sudah ada. ACO dibuat otomatis oleh
-- endpoint sync ACO (AcosModel.syncAcos) yang membaca penanda `//@SHIPPER-PROSPEK`
-- di shipperprospek.controller.ts — jalankan sync itu dulu bila belum.
--
-- Aman dijalankan berulang (hapus dulu baris miliknya sendiri).
-- Pembatalan:
--   DELETE FROM acl USING acos
--     WHERE acl.aco_id = acos.id AND acos.class = 'SHIPPER-PROSPEK';
--   DELETE FROM menus WHERE title = 'SHIPPER PROSPEK';
BEGIN;

-- 1. Item menu, satu induk dengan SHIPPER (grup RELASI), urutan sesudahnya.
DELETE FROM menus WHERE title = 'SHIPPER PROSPEK';

INSERT INTO menus (id, title, aco_id, icon, parentid, "order", statusaktif, modifiedby, created_at, updated_at)
SELECT
  '02-' || upper(public.get_uuid_v7()::text),
  'SHIPPER PROSPEK',
  a.id,
  s.icon,
  s.parentid,
  (SELECT COALESCE(max(m2."order"), 0) + 1 FROM menus m2 WHERE m2.parentid = s.parentid),
  s.statusaktif,
  'SEED-MODUL',
  now(),
  now()
FROM menus s
CROSS JOIN LATERAL (
  SELECT id FROM acos WHERE class = 'SHIPPER-PROSPEK' AND method = 'GET' LIMIT 1
) AS a
WHERE s.title = 'SHIPPER';

-- 2. Hak akses: role mana pun yang sudah boleh membuka menu JENIS-PROSES-FEE
--    ikut diberi semua aksi SHIPPER-PROSPEK (GET/POST/PUT/DELETE).
DELETE FROM acl USING acos
  WHERE acl.aco_id = acos.id AND acos.class = 'SHIPPER-PROSPEK';

INSERT INTO acl (id, aco_id, role_id, modifiedby, created_at, updated_at)
SELECT
  '02-' || upper(public.get_uuid_v7()::text),
  a.id,
  r.role_id,
  'SEED-MODUL',
  now(),
  now()
FROM acos a
CROSS JOIN (
  SELECT DISTINCT acl.role_id
  FROM acl
  JOIN acos ON acl.aco_id = acos.id
  WHERE acos.class = 'JENIS-PROSES-FEE'
) AS r
WHERE a.class = 'SHIPPER-PROSPEK';

DO $$
DECLARE n_menu integer; n_acl integer;
BEGIN
  SELECT count(*) INTO n_menu FROM menus WHERE title = 'SHIPPER PROSPEK';
  SELECT count(*) INTO n_acl FROM acl JOIN acos ON acl.aco_id = acos.id
    WHERE acos.class = 'SHIPPER-PROSPEK';
  IF n_menu <> 1 THEN
    RAISE EXCEPTION 'menu SHIPPER PROSPEK gagal dibuat (% baris) — cek ACO SHIPPER-PROSPEK->GET & menu SHIPPER', n_menu;
  END IF;
  RAISE NOTICE 'menu: % baris, acl: % baris', n_menu, n_acl;
END $$;

COMMIT;
