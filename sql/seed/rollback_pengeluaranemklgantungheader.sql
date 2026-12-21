-- Membatalkan seed_pengeluaranemklgantungheader.sql.
BEGIN;
DELETE FROM pengeluaranemklgantungdetail WHERE modifiedby = 'SEEDPEGH';
DELETE FROM pengeluaranemklgantungheader WHERE modifiedby = 'SEEDPEGH';
COMMIT;
