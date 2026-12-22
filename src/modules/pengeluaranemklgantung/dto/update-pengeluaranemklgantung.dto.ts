import { isRecordExistCI, isRecordExist } from 'src/utils/utils.service';
import { z } from 'zod';

export const UpdatePengeluaranemklgantungSchema = z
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

    format: z
      .string()
      .trim()
      .min(1, { message: 'Format is required' })
      .refine(async (v) => await isRecordExist('id', v, 'parameter'), {
        message: 'Format tidak valid',
      }),
    format_text: z.string().nullable().optional(),

    // Constraint FK ke tabel parameter sudah di-drop (lihat
    // sql/drop-fk-modul-uji.sql), jadi id status aktif yang tidak ada TIDAK lagi
    // ditolak database. Pengecekannya pindah ke sini supaya tetap 400 dengan
    // pesan di field-nya, bukan tersimpan diam-diam.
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
      'pengeluaranemklgantung',
      data.id ?? undefined,
    );
    if (existsName) {
      ctx.addIssue({
        path: ['nama'],
        code: 'custom',
        message: 'Pengeluaran Emkl Gantung dengan nama ini sudah ada',
      });
    }
  });

export type UpdatePengeluaranemklgantungDto = z.infer<
  typeof UpdatePengeluaranemklgantungSchema
>;
