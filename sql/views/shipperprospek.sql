-- View shipperprospek (calon pelanggan yang diajukan marketing sebelum jadi
-- shipper). Bentuknya mengikuti vshipper: kolom tabel apa adanya + kolom
-- turunan hasil join (nama marketing, nama shipper induk, text/memo status
-- aktif), supaya ShipperprospekService tidak merakit join-nya sendiri di
-- setiap request — dan supaya filter, search, sort serta perhitungan posisi
-- baris memakai sumber yang sama persis.
--
-- Terapkan MANUAL: tidak ada migration yang membuat view di repo ini.
CREATE OR REPLACE VIEW vshipperprospek AS
SELECT
  u.id,
  u.marketing_id,
  r1.nama AS marketing_id_text,
  u.kodeprospek,
  u.namashipperprospek,
  u.parentshipper_id,
  r2.nama AS parentshipper_id_text,
  u.namashipper,
  u.npwp,
  u.nik,
  u.npwpnik,
  u.nitku,
  u.alamatfakturpajak,
  u.alamatkantor,
  u.namapemilik,
  u.telp,
  u.fax,
  u.email,
  u.website,
  u.contactperson,
  u.notelp,
  u.creditterm,
  u.prosedurpenagihan,
  u.syaratpenagihan,
  u.pickeuangan,
  u.notelpkeuangan,
  u.latarbelakangkepemilikankantor,
  u.jenisusaha,
  u.volumeperbulan,
  u.kompetitor,
  u.referensi,
  u.usercabang,
  u.tgltransfer,
  u.nominalplafon,
  u.initial,
  u.tipe,
  u.transferdari,
  u.atasnama,
  u.norekening,
  u.bank,
  u.keterangan,
  u.statusaktif,
  p1.text AS statusaktif_text,
  p1.memo AS statusaktif_memo,
  u.info,
  u.modifiedby,
  u.created_at,
  u.updated_at
FROM shipperprospek u
LEFT JOIN marketing r1 ON u.marketing_id = r1.id
LEFT JOIN shipper r2 ON u.parentshipper_id = r2.id
LEFT JOIN parameter p1 ON u.statusaktif = p1.id;
