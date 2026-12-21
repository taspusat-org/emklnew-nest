-- View jenisprosesfee. Bentuknya mengikuti vtrado: kolom tabel apa adanya
-- ditambah text/memo status aktif hasil join ke parameter, supaya
-- JenisprosesfeeService tidak merakit join itu di setiap request — dan supaya
-- filter, search, sort serta perhitungan posisi baris memakai sumber yang
-- sama persis.
--
-- Terapkan MANUAL: tidak ada migration yang membuat view di repo ini.
CREATE OR REPLACE VIEW vjenisprosesfee AS
SELECT
  u.id,
  u.nama,
  u.keterangan,
  u.statusaktif,
  p2.text AS statusaktif_text,
  p2.memo AS statusaktif_memo,
  u.info,
  u.modifiedby,
  u.created_at,
  u.updated_at
FROM jenisprosesfee u
LEFT JOIN parameter p2 ON u.statusaktif = p2.id;
