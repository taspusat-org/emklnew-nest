-- Seed 500 baris shipperprospek untuk menguji grid: lazy load, Ctrl+Home /
-- Ctrl+End, sorting, filter, dan posisi baris setelah add/edit.
--
-- Catatan sengaja:
--  * namashipperprospek dibuat UNIK (urutan alfabetis sengaja berbeda dari
--    urutan insert) supaya baris hasil seed tetap bisa di-EDIT lewat UI —
--    validasi nama unik akan menolak baris kembar.
--  * marketing_id, statusaktif, tipe, dan bank sengaja banyak yang kembar:
--    mengurutkan grid pakai kolom itu menghasilkan blok nilai sama yang besar,
--    yang justru menguji tiebreaker `id` pada perhitungan posisi baris.
--  * Semua baris ditandai modifiedby = 'SEED500' supaya gampang dibersihkan:
--      DELETE FROM shipperprospek WHERE modifiedby = 'SEED500';
BEGIN;

DELETE FROM shipperprospek WHERE modifiedby = 'SEED500';

INSERT INTO shipperprospek (
  id, marketing_id, kodeprospek, namashipperprospek, namashipper, npwp, nik,
  alamatkantor, namapemilik, telp, fax, email, website, contactperson, notelp,
  creditterm, jenisusaha, volumeperbulan, kompetitor, referensi, usercabang,
  tgltransfer, nominalplafon, initial, tipe, transferdari, atasnama,
  norekening, bank, keterangan, statusaktif, modifiedby, created_at, updated_at
)
SELECT
  '02-' || upper(public.get_uuid_v7()::text),
  m.id,
  'PRS' || lpad(g.i::text, 5, '0'),
  -- huruf depan berputar A..Z supaya urutan nama != urutan insert
  'CALON ' || chr(65 + (g.i % 26)) || ' ' || lpad(g.i::text, 3, '0'),
  'PT SEED SHIPPER ' || lpad(g.i::text, 3, '0'),
  lpad(((g.i * 7919) % 99999999)::text, 15, '0'),
  lpad(((g.i * 104729) % 999999999)::text, 16, '0'),
  'JL. SEED NO. ' || g.i || ' BLOK ' || chr(65 + (g.i % 8)),
  'PEMILIK ' || lpad(g.i::text, 3, '0'),
  '021-' || lpad(((g.i * 37) % 9999999)::text, 7, '0'),
  '021-' || lpad(((g.i * 41) % 9999999)::text, 7, '0'),
  'SEED' || lpad(g.i::text, 3, '0') || '@CONTOH.CO.ID',
  'WWW.SEED' || lpad(g.i::text, 3, '0') || '.CO.ID',
  'CP ' || chr(65 + (g.i % 26)) || lpad(g.i::text, 3, '0'),
  '0812' || lpad(((g.i * 53) % 99999999)::text, 8, '0'),
  (ARRAY[0, 7, 14, 21, 30, 45, 60])[1 + (g.i % 7)],
  (ARRAY['EKSPEDISI', 'MANUFAKTUR', 'TRADING', 'KONTRAKTOR', 'RETAIL'])[1 + (g.i % 5)],
  ((g.i % 40) + 1)::text || ' CONTAINER',
  (ARRAY['KOMPETITOR A', 'KOMPETITOR B', 'KOMPETITOR C', NULL])[1 + (g.i % 4)],
  (ARRAY['REFERENSI INTERNAL', 'REFERENSI PELANGGAN', 'PAMERAN', NULL])[1 + (g.i % 4)],
  (ARRAY['PUSAT', 'CABANG SURABAYA', 'CABANG SEMARANG'])[1 + (g.i % 3)],
  (DATE '2026-01-01' + ((g.i * 3) % 330))::timestamptz,
  ((g.i % 25) + 1) * 10000000,
  chr(65 + (g.i % 26)) || chr(65 + ((g.i * 3) % 26)),
  (ARRAY['PERUSAHAAN', 'PERORANGAN'])[1 + (g.i % 2)],
  (ARRAY['REKENING PERUSAHAAN', 'REKENING PRIBADI'])[1 + (g.i % 2)],
  'ATAS NAMA ' || lpad(g.i::text, 3, '0'),
  lpad(((g.i * 911) % 9999999999)::text, 12, '0'),
  (ARRAY['BCA', 'MANDIRI', 'BNI', 'BRI', 'PERMATA'])[1 + (g.i % 5)],
  'DATA SEED UNTUK UJI GRID',
  CASE WHEN g.i % 5 = 0 THEN p_non.id ELSE p_aktif.id END,
  'SEED500',
  now() - ((500 - g.i) || ' minutes')::interval,
  now() - ((500 - g.i) || ' minutes')::interval
FROM generate_series(1, 500) AS g(i)
-- marketing diputar: 500 baris dibagi ke semua marketing yang ada
CROSS JOIN LATERAL (
  SELECT id FROM marketing ORDER BY nama, id
  OFFSET (g.i % GREATEST((SELECT count(*) FROM marketing), 1)) LIMIT 1
) AS m
CROSS JOIN LATERAL (
  SELECT id FROM parameter
  WHERE grp = 'STATUS AKTIF' AND upper(trim(text)) = 'AKTIF' LIMIT 1
) AS p_aktif
CROSS JOIN LATERAL (
  SELECT id FROM parameter
  WHERE grp = 'STATUS AKTIF' AND upper(trim(text)) = 'NON AKTIF' LIMIT 1
) AS p_non;

-- Gagal keras kalau prasyaratnya tidak ada (marketing / parameter kosong),
-- supaya seed tidak diam-diam memasukkan 0 baris.
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM shipperprospek WHERE modifiedby = 'SEED500';
  IF n <> 500 THEN
    RAISE EXCEPTION 'seed shipperprospek gagal: % baris, bukan 500 (cek tabel marketing & parameter STATUS AKTIF)', n;
  END IF;
END $$;

COMMIT;

-- Cek cepat:
--   SELECT count(*) FROM shipperprospek WHERE modifiedby = 'SEED500';
--   SELECT namashipperprospek, marketing_id_text, statusaktif_text
--     FROM vshipperprospek ORDER BY namashipperprospek LIMIT 10;
