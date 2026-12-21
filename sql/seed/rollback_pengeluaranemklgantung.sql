-- Membatalkan seed_pengeluaranemklgantung.sql.
BEGIN;
DELETE FROM pengeluaranemklgantung WHERE modifiedby = 'SEEDPEG';
COMMIT;
