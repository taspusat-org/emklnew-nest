import { isRecordExist, isRecordExistCI } from 'src/utils/utils.service';
import { z } from 'zod';

export const UpdateJenisOrderanSchema = z
  .object({
    // id & statusaktif = varchar UUID, bukan angka. z.number() bikin
    // self-exclude di isRecordExistCI meleset (id UUID != angka) sehingga edit
    // tanpa ganti nama salah dianggap "nama sudah ada".
    id: z.string().optional(),
    // Aturan WAJIB sama dengan Create: tanpa .trim() nama berisi spasi saja
    // lolos lewat EDIT padahal ditolak saat ADD, dan tanpa .max(100) nama 101
    // karakter pun lolos.
    nama: z.string().trim().min(1, { message: 'NAMA is required' }).max(100),
    keterangan: z.string().trim().min(1, { message: 'KETERANGAN is required' }),

    // Constraint FK ke parameter sudah di-drop, jadi id acuan yang tidak ada
    // TIDAK lagi ditolak database. Pengecekannya pindah ke sini.
    statusformat: z
      .string()
      .trim()
      .min(1, { message: 'Format is required' })
      .refine(async (v) => await isRecordExist('id', v, 'parameter'), {
        message: 'Format tidak valid',
      }),
    statusformat_text: z.string().nullable().optional(),

    statusaktif: z
      .string()
      .trim()
      .min(1, { message: 'Status Aktif is required' })
      .refine(async (v) => await isRecordExist('id', v, 'parameter'), {
        message: 'Status Aktif tidak valid',
      }),
    text: z.string().nullable().optional(),

    info: z.string().nullable().optional(),
    modifiedby: z.string().nullable().optional(),
  })
  .superRefine(async (data, ctx) => {
    const existsName = await isRecordExistCI(
      'nama',
      data.nama,
      'jenisorder',
      data.id ?? undefined,
    );
    if (existsName) {
      ctx.addIssue({
        path: ['nama'],
        code: 'custom',
        message: 'Jenis Orderan dengan nama ini sudah ada',
      });
    }
  });

export type UpdateJenisOrderanDto = z.infer<typeof UpdateJenisOrderanSchema>;
