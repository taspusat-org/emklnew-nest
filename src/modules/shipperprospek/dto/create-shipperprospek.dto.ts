import { z } from 'zod';
import { isRecordExist, isRecordExistCI } from 'src/utils/utils.service';
import { zodDateField, zodNumberField } from 'src/utils/field-helpers';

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
    .max(255, { message: 'NAMASHIPPERPROSPEK MAKSIMAL 255 KARAKTER' }),
  marketing_id: z
    .string()
    .trim()
    .min(1, { message: 'Marketing Wajib Dipilih' })
    .refine(async (v) => await isRecordExist('id', v, 'marketing'), {
      message: 'Marketing tidak valid',
    }),
  statusaktif: z
    .string()
    .trim()
    .min(1, { message: 'Status Aktif Wajib Diisi' })
    .refine(async (v) => await isRecordExist('id', v, 'parameter'), {
      message: 'Status Aktif tidak valid',
    }),

  kodeprospek: z
    .string()
    .trim()
    .max(255, { message: 'KODEPROSPEK MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  parentshipper_id: z
    .string()
    .nullable()
    .optional()
    .refine(async (v) => !v || (await isRecordExist('id', v, 'shipper')), {
      message: 'PARENTSHIPPER_ID TIDAK VALID',
    }),
  namashipper: z
    .string()
    .trim()
    .max(255, { message: 'NAMASHIPPER MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  npwp: z
    .string()
    .trim()
    .max(255, { message: 'NPWP MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  nik: z
    .string()
    .trim()
    .max(255, { message: 'NIK MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  npwpnik: z
    .string()
    .trim()
    .max(255, { message: 'NPWPNIK MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  nitku: z
    .string()
    .trim()
    .max(255, { message: 'NITKU MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  alamatfakturpajak: z.string().nullable().optional(),
  alamatkantor: z.string().nullable().optional(),
  namapemilik: z
    .string()
    .trim()
    .max(255, { message: 'NAMAPEMILIK MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  telp: z
    .string()
    .trim()
    .max(255, { message: 'TELP MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  fax: z
    .string()
    .trim()
    .max(255, { message: 'FAX MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  email: z
    .string()
    .trim()
    .max(255, { message: 'EMAIL MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  website: z
    .string()
    .trim()
    .max(255, { message: 'WEBSITE MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  contactperson: z
    .string()
    .trim()
    .max(255, { message: 'CONTACTPERSON MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  notelp: z
    .string()
    .trim()
    .max(255, { message: 'NOTELP MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  creditterm: zodNumberField('CREDITTERM', { required: false }),
  nominalplafon: zodNumberField('NOMINALPLAFON', { required: false }),
  prosedurpenagihan: z.string().nullable().optional(),
  syaratpenagihan: z.string().nullable().optional(),
  pickeuangan: z
    .string()
    .trim()
    .max(255, { message: 'PICKEUANGAN MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  notelpkeuangan: z
    .string()
    .trim()
    .max(255, { message: 'NOTELPKEUANGAN MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  latarbelakangkepemilikankantor: z
    .string()
    .trim()
    .max(255, {
      message: 'LATARBELAKANGKEPEMILIKANKANTOR MAKSIMAL 255 KARAKTER',
    })
    .nullable()
    .optional(),
  jenisusaha: z
    .string()
    .trim()
    .max(255, { message: 'JENISUSAHA MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  volumeperbulan: z
    .string()
    .trim()
    .max(255, { message: 'VOLUMEPERBULAN MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  kompetitor: z
    .string()
    .trim()
    .max(255, { message: 'KOMPETITOR MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  referensi: z
    .string()
    .trim()
    .max(255, { message: 'REFERENSI MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  usercabang: z
    .string()
    .trim()
    .max(255, { message: 'USERCABANG MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  tgltransfer: zodDateField('TGLTRANSFER', false),
  initial: z
    .string()
    .trim()
    .max(255, { message: 'INITIAL MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  tipe: z
    .string()
    .trim()
    .max(255, { message: 'TIPE MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  transferdari: z
    .string()
    .trim()
    .max(255, { message: 'TRANSFERDARI MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  atasnama: z
    .string()
    .trim()
    .max(255, { message: 'ATASNAMA MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  norekening: z
    .string()
    .trim()
    .max(255, { message: 'NOREKENING MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
  bank: z
    .string()
    .trim()
    .max(255, { message: 'BANK MAKSIMAL 255 KARAKTER' })
    .nullable()
    .optional(),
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
