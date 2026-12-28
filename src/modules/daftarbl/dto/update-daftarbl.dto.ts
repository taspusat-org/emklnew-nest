import { isRecordExistCI, isRecordExist } from 'src/utils/utils.service';
import { z } from 'zod';

export const UpdateDaftarblSchema = z
  .object({
    // id & statusaktif = varchar UUID, bukan angka. z.number() bikin
    // self-exclude di isRecordExistCI meleset (id UUID != angka) sehingga edit
    // tanpa ganti nama salah dianggap "nama sudah ada".
    id: z.string().optional(),
    // Aturan WAJIB sama dengan CreateDaftarblSchema: tanpa .trim() nama
    // berisi spasi saja lolos, tanpa .max(100) nama 101 karakter lolos lewat
    // EDIT padahal ditolak saat ADD.
    nama: z.string().trim().min(1, { message: 'Nama Wajib Diisi' }).max(100),
    keterangan: z.string().trim().min(1, { message: 'KETERANGAN is required' }),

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
      'daftarbl',
      data.id ?? undefined,
    );
    if (existsName) {
      ctx.addIssue({
        path: ['nama'],
        code: 'custom',
        message: 'Daftar BL dengan nama ini sudah ada',
      });
    }
  });

export type UpdateDaftarblDto = z.infer<typeof UpdateDaftarblSchema>;
