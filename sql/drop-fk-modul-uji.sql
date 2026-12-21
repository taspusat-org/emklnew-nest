-- Drop FOREIGN KEY constraint pada tabel modul yang diuji.
-- Relasinya TETAP ADA secara logika (kolom *_id / *_nobukti masih menunjuk
-- tabel induknya); yang dilepas cuma penjaga di sisi database. Validasi
-- isian pindah ke zod DTO lewat isRecordExist().
--
-- Catatan: hampir semua constraint ada DUA KALI (FK_... dan fk_...),
-- sisa migrasi dari MSSQL.

-- bldetail
ALTER TABLE "bldetail" DROP CONSTRAINT IF EXISTS "FK_bldetail_bl_id_blheader"; -- bl_id -> blheader.id
ALTER TABLE "bldetail" DROP CONSTRAINT IF EXISTS "fk_bldetail_bl_id_blheader"; -- bl_id -> blheader.id
ALTER TABLE "bldetail" DROP CONSTRAINT IF EXISTS "fk_bldetail_blheader"; -- bl_id -> blheader.id
-- blheader
ALTER TABLE "blheader" DROP CONSTRAINT IF EXISTS "FK_blheader_schedule_id_schedulekapal"; -- schedule_id -> schedulekapal.id
ALTER TABLE "blheader" DROP CONSTRAINT IF EXISTS "FK_blheader_shippinginstruction_nobukti_shippinginstructionhead"; -- shippinginstruction_nobukti -> shippinginstructionheader.nobukti
ALTER TABLE "blheader" DROP CONSTRAINT IF EXISTS "FK_blheader_statusformat_parameter"; -- statusformat -> parameter.id
ALTER TABLE "blheader" DROP CONSTRAINT IF EXISTS "fk_blheader_schedule_id_schedulekapal"; -- schedule_id -> schedulekapal.id
ALTER TABLE "blheader" DROP CONSTRAINT IF EXISTS "fk_blheader_shippinginstruction_nobukti_shippinginstructionhead"; -- shippinginstruction_nobukti -> shippinginstructionheader.nobukti
ALTER TABLE "blheader" DROP CONSTRAINT IF EXISTS "fk_blheader_statusformat_parameter"; -- statusformat -> parameter.id
-- daftarbl
ALTER TABLE "daftarbl" DROP CONSTRAINT IF EXISTS "FK_daftarbl_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "daftarbl" DROP CONSTRAINT IF EXISTS "fk_daftarbl_statusaktif_parameter"; -- statusaktif -> parameter.id
-- divisi
ALTER TABLE "divisi" DROP CONSTRAINT IF EXISTS "FK_divisi_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "divisi" DROP CONSTRAINT IF EXISTS "fk_divisi_statusaktif_parameter"; -- statusaktif -> parameter.id
-- estimasibiayadetailbiaya
ALTER TABLE "estimasibiayadetailbiaya" DROP CONSTRAINT IF EXISTS "FK_estimasibiayadetailbiaya_biayaemkl_id_biayaemkl"; -- biayaemkl_id -> biayaemkl.id
ALTER TABLE "estimasibiayadetailbiaya" DROP CONSTRAINT IF EXISTS "FK_estimasibiayadetailbiaya_estimasibiaya_id_estimasibiayaheade"; -- estimasibiaya_id -> estimasibiayaheader.id
ALTER TABLE "estimasibiayadetailbiaya" DROP CONSTRAINT IF EXISTS "FK_estimasibiayadetailbiaya_link_id_hargatrucking"; -- link_id -> hargatrucking.id
ALTER TABLE "estimasibiayadetailbiaya" DROP CONSTRAINT IF EXISTS "fk_estimasibiayadetailbiaya_biayaemkl_id_biayaemkl"; -- biayaemkl_id -> biayaemkl.id
ALTER TABLE "estimasibiayadetailbiaya" DROP CONSTRAINT IF EXISTS "fk_estimasibiayadetailbiaya_estimasibiaya_id_estimasibiayaheade"; -- estimasibiaya_id -> estimasibiayaheader.id
-- estimasibiayadetailinvoice
ALTER TABLE "estimasibiayadetailinvoice" DROP CONSTRAINT IF EXISTS "FK_estimasibiayadetailInvoice_biayaemkl_id_biayaemkl"; -- biayaemkl_id -> biayaemkl.id
ALTER TABLE "estimasibiayadetailinvoice" DROP CONSTRAINT IF EXISTS "FK_estimasibiayadetailInvoice_estimasibiaya_id_estimasibiayahea"; -- estimasibiaya_id -> estimasibiayaheader.id
ALTER TABLE "estimasibiayadetailinvoice" DROP CONSTRAINT IF EXISTS "FK_estimasibiayadetailInvoice_link_id_hargatrucking"; -- link_id -> hargatrucking.id
ALTER TABLE "estimasibiayadetailinvoice" DROP CONSTRAINT IF EXISTS "fk_estimasibiayadetailinvoice_biayaemkl_id_biayaemkl"; -- biayaemkl_id -> biayaemkl.id
ALTER TABLE "estimasibiayadetailinvoice" DROP CONSTRAINT IF EXISTS "fk_estimasibiayadetailinvoice_estimasibiaya_id_estimasibiayahea"; -- estimasibiaya_id -> estimasibiayaheader.id
-- estimasibiayaheader
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_asuransi_id_asuransi"; -- asuransi_id -> asuransi.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_comodity_id_comodity"; -- comodity_id -> comodity.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_consignee_id_consignee"; -- consignee_id -> consignee.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_jenisorder_id_jenisorderan"; -- jenisorder_id -> jenisorder.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_orderan_nobukti_orderanheader"; -- orderan_nobukti -> orderanheader.nobukti
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_shipper_id_shipper"; -- shipper_id -> shipper.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "FK_estimasibiayaheader_statusppn_parameter"; -- statusppn -> parameter.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "fk_estimasibiayaheader_comodity_id_comodity"; -- comodity_id -> comodity.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "fk_estimasibiayaheader_consignee_id_consignee"; -- consignee_id -> consignee.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "fk_estimasibiayaheader_jenisorder_id_jenisorderan"; -- jenisorder_id -> jenisorder.id
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "fk_estimasibiayaheader_orderan_nobukti_orderanheader"; -- orderan_nobukti -> orderanheader.nobukti
ALTER TABLE "estimasibiayaheader" DROP CONSTRAINT IF EXISTS "fk_estimasibiayaheader_statusppn_parameter"; -- statusppn -> parameter.id
-- jenisprosesfee
ALTER TABLE "jenisprosesfee" DROP CONSTRAINT IF EXISTS "FK_jenisprosesfee_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "jenisprosesfee" DROP CONSTRAINT IF EXISTS "fk_jenisprosesfee_statusaktif_parameter"; -- statusaktif -> parameter.id
-- pengeluaranemklgantung
ALTER TABLE "pengeluaranemklgantung" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantung_format_parameter"; -- format -> parameter.id
ALTER TABLE "pengeluaranemklgantung" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantung_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "pengeluaranemklgantung" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantung_format_parameter"; -- format -> parameter.id
ALTER TABLE "pengeluaranemklgantung" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantung_statusaktif_parameter"; -- statusaktif -> parameter.id
-- pengeluaranemklgantungdetail
ALTER TABLE "pengeluaranemklgantungdetail" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantungdetail_pengeluaranemklgantungheader_id"; -- pengeluaranemklgantungheader_id -> pengeluaranemklgantungheader.id
ALTER TABLE "pengeluaranemklgantungdetail" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantungdetail_pengeluaranemklgantungheader_id"; -- pengeluaranemklgantungheader_id -> pengeluaranemklgantungheader.id
-- pengeluaranemklgantungheader
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantungheader_bank_id_bank"; -- bank_id -> bank.id
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantungheader_karyawan_id_karyawan"; -- karyawan_id -> karyawan.id
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantungheader_kasgantungheader"; -- kasgantung_nobukti -> kasgantungheader.nobukti
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "FK_pengeluaranemklgantungheader_statusformat_parameter"; -- statusformat -> parameter.id
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantungheader_bank_id_bank"; -- bank_id -> bank.id
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantungheader_karyawan_id_karyawan"; -- karyawan_id -> karyawan.id
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantungheader_kasgantungheader"; -- kasgantung_nobukti -> kasgantungheader.nobukti
ALTER TABLE "pengeluaranemklgantungheader" DROP CONSTRAINT IF EXISTS "fk_pengeluaranemklgantungheader_statusformat_parameter"; -- statusformat -> parameter.id
-- shippinginstructiondetail
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetail_daftarbl_id_daftarbl"; -- daftarbl_id -> daftarbl.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetail_emkllain_id_emkl"; -- emkl_id -> emkl.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetail_shippinginstruction_id_shippingins"; -- shippinginstruction_id -> shippinginstructionheader.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetail_statusformat_parameter"; -- statusformat -> parameter.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetail_statuspisahbl_parameter"; -- statuspisahbl -> parameter.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetail_tujuankapal_id_tujuankapal"; -- tujuankapal_id -> tujuankapal.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "fk_shippinginstructiondetail_daftarbl_id_daftarbl"; -- daftarbl_id -> daftarbl.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "fk_shippinginstructiondetail_shippinginstruction_id_shippingins"; -- shippinginstruction_id -> shippinginstructionheader.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "fk_shippinginstructiondetail_statusformat_parameter"; -- statusformat -> parameter.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "fk_shippinginstructiondetail_statuspisahbl_parameter"; -- statuspisahbl -> parameter.id
ALTER TABLE "shippinginstructiondetail" DROP CONSTRAINT IF EXISTS "fk_shippinginstructiondetail_tujuankapal_id_tujuankapal"; -- tujuankapal_id -> tujuankapal.id
-- shippinginstructiondetailrincian
ALTER TABLE "shippinginstructiondetailrincian" DROP CONSTRAINT IF EXISTS "FK_shippinginstructiondetailrincian_orderanmuatan_nobukti"; -- orderanmuatan_nobukti -> orderanmuatan.nobukti
ALTER TABLE "shippinginstructiondetailrincian" DROP CONSTRAINT IF EXISTS "fk_shippinginstructiondetailrincian_orderanmuatan_nobukti"; -- orderanmuatan_nobukti -> orderanmuatan.nobukti
-- shippinginstructionheader
ALTER TABLE "shippinginstructionheader" DROP CONSTRAINT IF EXISTS "FK_shippinginstructionheader_schedule_id_schedulekapal"; -- schedule_id -> schedulekapal.id
ALTER TABLE "shippinginstructionheader" DROP CONSTRAINT IF EXISTS "FK_shippinginstructionheader_statusformat_parameter"; -- statusformat -> parameter.id
ALTER TABLE "shippinginstructionheader" DROP CONSTRAINT IF EXISTS "fk_shippinginstructionheader_schedule_id_schedulekapal"; -- schedule_id -> schedulekapal.id
ALTER TABLE "shippinginstructionheader" DROP CONSTRAINT IF EXISTS "fk_shippinginstructionheader_statusformat_parameter"; -- statusformat -> parameter.id
-- trado
ALTER TABLE "trado" DROP CONSTRAINT IF EXISTS "FK_trado_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "trado" DROP CONSTRAINT IF EXISTS "fk_trado_statusaktif_parameter"; -- statusaktif -> parameter.id

-- jenisorder (ditambahkan 19-12-2026)
ALTER TABLE "jenisorder" DROP CONSTRAINT IF EXISTS "FK_jenisorderan_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "jenisorder" DROP CONSTRAINT IF EXISTS "FK_jenisorderan_statusformat_parameter"; -- statusformat -> parameter.id
ALTER TABLE "jenisorder" DROP CONSTRAINT IF EXISTS "fk_jenisorderan_statusaktif_parameter"; -- statusaktif -> parameter.id
ALTER TABLE "jenisorder" DROP CONSTRAINT IF EXISTS "fk_jenisorderan_statusformat_parameter"; -- statusformat -> parameter.id
