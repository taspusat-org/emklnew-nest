import { z } from 'zod';
import { isRecordExistCI } from 'src/utils/utils.service';

// ------------------------
// 1. BASE FIELDS
// ------------------------
// Semua *_id bertipe TEXT di database (varchar UUID), jadi z.string() — bukan
// z.number(). z.number() membuat SIMPAN gagal diam-diam tanpa pesan apa pun.
const baseFields = {
  namashipperprospek: z
    .string()
    .trim()
    .min(1, { message: 'Nama Calon Pelanggan Wajib Diisi' })
    .max(255),
  marketing_id: z.string().min(1, { message: 'Marketing Wajib Dipilih' }),
  statusaktif: z.string().min(1, { message: 'Status Aktif Wajib Diisi' }),

  kodeprospek: z.string().max(255).nullable().optional(),
  parentshipper_id: z.string().nullable().optional(),
  namashipper: z.string().max(255).nullable().optional(),
  npwp: z.string().max(255).nullable().optional(),
  nik: z.string().max(255).nullable().optional(),
  npwpnik: z.string().max(255).nullable().optional(),
  nitku: z.string().max(255).nullable().optional(),
  alamatfakturpajak: z.string().nullable().optional(),
  alamatkantor: z.string().nullable().optional(),
  namapemilik: z.string().max(255).nullable().optional(),
  telp: z.string().max(255).nullable().optional(),
  fax: z.string().max(255).nullable().optional(),
  email: z.string().max(255).nullable().optional(),
  website: z.string().max(255).nullable().optional(),
  contactperson: z.string().max(255).nullable().optional(),
  notelp: z.string().max(255).nullable().optional(),
  // Angka dikirim form sebagai string ber-pemisah ribuan; backend yang
  // menormalkannya lewat toNumber, jadi di sini longgar.
  creditterm: z.union([z.string(), z.number()]).nullable().optional(),
  nominalplafon: z.union([z.string(), z.number()]).nullable().optional(),
  prosedurpenagihan: z.string().nullable().optional(),
  syaratpenagihan: z.string().nullable().optional(),
  pickeuangan: z.string().max(255).nullable().optional(),
  notelpkeuangan: z.string().max(255).nullable().optional(),
  latarbelakangkepemilikankantor: z.string().max(255).nullable().optional(),
  jenisusaha: z.string().max(255).nullable().optional(),
  volumeperbulan: z.string().max(255).nullable().optional(),
  kompetitor: z.string().max(255).nullable().optional(),
  referensi: z.string().max(255).nullable().optional(),
  usercabang: z.string().max(255).nullable().optional(),
  // dd-mm-yyyy dari form; dikonversi formatDateToSQL di service.
  tgltransfer: z.string().nullable().optional(),
  initial: z.string().max(255).nullable().optional(),
  tipe: z.string().max(255).nullable().optional(),
  transferdari: z.string().max(255).nullable().optional(),
  atasnama: z.string().max(255).nullable().optional(),
  norekening: z.string().max(255).nullable().optional(),
  bank: z.string().max(255).nullable().optional(),
  keterangan: z.string().nullable().optional(),

  // Hanya label tampilan dari lookup; ikut dikirim form, tidak disimpan.
  marketing_id_text: z.string().nullable().optional(),
  parentshipper_id_text: z.string().nullable().optional(),
  statusaktif_text: z.string().nullable().optional(),
  // modifiedby diisi di backend, optional di request body
  modifiedby: z.string().nullable().optional(),
  info: z.string().nullable().optional(),
};

// ------------------------
// 2. KHUSUS CREATE
// ------------------------
export const CreateShipperprospekSchema = z
  .object({
    ...baseFields,
  })
  .superRefine(async (data, ctx) => {
    // Cek unik hanya untuk create (excludeId tidak ada)
    const existsName = await isRecordExistCI(
      'namashipperprospek',
      data.namashipperprospek,
      'shipperprospek',
    );
    if (existsName) {
      ctx.addIssue({
        path: ['namashipperprospek'],
        code: 'custom',
        message: 'Calon pelanggan dengan nama ini sudah ada',
      });
    }
  });
export type CreateShipperprospekDto = z.infer<
  typeof CreateShipperprospekSchema
>;

// ------------------------
// 3. KHUSUS UPDATE
// ------------------------
export const UpdateShipperprospekSchema = z
  .object({
    ...baseFields,
    // .nullable(): form mengirim id null (bukan undefined) saat belum terisi,
    // dan .optional() saja menolaknya -> SIMPAN diam tanpa pesan. id di db ini
    // varchar UUID, jangan z.number(): self-exclude di isRecordExistCI meleset
    // sehingga edit tanpa ganti nama salah dianggap "nama sudah ada".
    id: z.string().nullable().optional(),
  })
  .superRefine(async (data, ctx) => {
    // Exclude diri sendiri dari pengecekan unik
    const existsName = await isRecordExistCI(
      'namashipperprospek',
      data.namashipperprospek,
      'shipperprospek',
      data.id ?? undefined,
    );

    if (existsName) {
      ctx.addIssue({
        path: ['namashipperprospek'],
        code: 'custom',
        message: 'Calon pelanggan dengan nama ini sudah ada',
      });
    }
  });
export type UpdateShipperprospekDto = z.infer<
  typeof UpdateShipperprospekSchema
>;
