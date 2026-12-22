-- Membatalkan seed_shippinginstruction.sql.
--
-- Semua baris seed ditandai modifiedby = 'SEEDSI'. Urutannya dari anak ke
-- induk karena orderanmuatan.nobukti dirujuk FK dari rincian SI.
--
-- Jalankan: psql -h <host> -U <user> -d <db> -f sql/seed/rollback_shippinginstruction.sql

BEGIN;

DELETE FROM shippinginstructiondetailrincian WHERE modifiedby = 'SEEDSI';
DELETE FROM shippinginstructiondetail WHERE modifiedby = 'SEEDSI';
DELETE FROM shippinginstructionheader WHERE modifiedby = 'SEEDSI';
DELETE FROM orderanmuatan WHERE modifiedby = 'SEEDSI';

COMMIT;
