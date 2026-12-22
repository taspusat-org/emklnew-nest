-- Isi `nama` trado lama yang kosong dari nopol di depan `keterangan`.
--
-- Data lama menyimpan nopol di keterangan dengan pola "<NOPOL> - <catatan>",
-- sementara kolom `nama` dibiarkan kosong. Akibatnya lookup TRADO di form
-- booking orderan muatan menampilkan baris kosong: lookup itu memakai `nama`.
--
-- Hanya menyentuh baris yang `nama`-nya memang kosong DAN keterangannya punya
-- pemisah " - ", jadi aman dijalankan berulang dan tidak menimpa nama yang
-- sudah ada. `modifiedby` & `updated_at` sengaja TIDAK diubah supaya jejak
-- pemilik data lama tetap utuh.
--
-- Pembatalnya: sql/seed/rollback_trado_nama.sql

BEGIN;

UPDATE trado
SET nama = upper(trim(split_part(keterangan, ' - ', 1)))
WHERE coalesce(trim(nama), '') = ''
  AND position(' - ' IN coalesce(keterangan, '')) > 0;

COMMIT;

-- Sisa yang masih kosong (keterangannya memang tidak berisi nopol) harus
-- diisi manual.
SELECT count(*) AS masih_kosong
FROM trado
WHERE coalesce(trim(nama), '') = '';
