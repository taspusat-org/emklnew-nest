import { z } from 'zod';
import { isRecordExistCI, isRecordExist } from 'src/utils/utils.service';

// ------------------------
// 1. BASE FIELDS
// ------------------------
const baseFields = {
  nama: z.string().trim().min(1, { message: 'Nama Wajib Diisi' }).max(100),
  // .trim() WAJIB sebelum .min(1): tanpa itu keterangan berisi spasi saja
  // lolos, sama seperti `nama` di atas.
  keterangan: z
    .string()
    .trim()
    .min(1, { message: 'Keterangan Wajib Diisi' })
    .max(100),
  // Constraint FK ke tabel parameter sudah di-drop (lihat
  // sql/drop-fk-modul-uji.sql), jadi id status aktif yang tidak ada TIDAK lagi
  // ditolak database. Pengecekannya pindah ke sini supaya tetap 400 dengan
  // pesan di field-nya, bukan tersimpan diam-diam.
  statusaktif: z
    .string()
    .trim()
    .min(1, { message: 'Status Aktif Wajib Diisi' })
    .refine(async (v) => await isRecordExist('id', v, 'parameter'), {
      message: 'Status Aktif tidak valid',
    }),
  // Hanya label tampilan dari lookup; ikut dikirim form, tidak disimpan.
  statusaktif_text: z.string().nullable().optional(),
  // modifiedby diisi di backend, optional di request body
  modifiedby: z.string().nullable().optional(),
};

// ------------------------
// 2. KHUSUS CREATE
// ------------------------
export const CreateJenisProsesFeeSchema = z
  .object({
    ...baseFields,
    // Field/aturan khusus create bisa ditambah di sini
  })
  .superRefine(async (data, ctx) => {
    // Cek unik hanya untuk create (excludeId tidak ada)
    const existsName = await isRecordExistCI(
      'nama',
      data.nama,
      'jenisprosesfee',
    );
    if (existsName) {
      ctx.addIssue({
        path: ['nama'],
        code: 'custom',
        message: 'Jenis Proses Fee dengan nama ini sudah ada',
      });
    }
    // Validasi khusus penambahan create dapat disimpan di sini
  });
export type CreateJenisProsesFeeDto = z.infer<
  typeof CreateJenisProsesFeeSchema
>;

// ------------------------
// 3. KHUSUS UPDATE
// ------------------------
export const UpdateJenisProsesFeeSchema = z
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
      'nama',
      data.nama,
      'jenisprosesfee',
      data.id ?? undefined,
    );

    if (existsName) {
      ctx.addIssue({
        path: ['nama'],
        code: 'custom',
        message: 'Jenis Proses Fee dengan nama ini sudah ada',
      });
    }
    // Validasi khusus update bisa diletakkan di sini
  });
export type UpdateJenisProsesFeeDto = z.infer<
  typeof UpdateJenisProsesFeeSchema
>;
