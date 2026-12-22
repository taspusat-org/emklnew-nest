-- Membatalkan seed_penerimaanemkl.sql. Anak dulu, baru induk.
BEGIN;
DELETE FROM penerimaanemkldetail WHERE modifiedby = 'SEEDPE';
DELETE FROM penerimaanemklheader WHERE modifiedby = 'SEEDPE';
DELETE FROM pengeluaranemkldetail WHERE modifiedby = 'SEEDPE';
DELETE FROM pengeluaranemklheader WHERE modifiedby = 'SEEDPE';
COMMIT;
