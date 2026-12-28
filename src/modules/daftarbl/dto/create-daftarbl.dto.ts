import { z } from 'zod';
import { isRecordExistCI, isRecordExist } from 'src/utils/utils.service';
export const CreateDaftarblSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, { message: 'Nama Wajib Diisi' })
    .max(100)
    .refine(
      async (value) => {
        const exists = await isRecordExistCI('nama', value, 'daftarbl');
        return !exists; // Validasi jika nama sudah ada
      },
      {
        message: 'Daftar BL dengan dengan nama ini sudah ada',
      },
    ),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN is required' }),

  // statusaktif menyimpan id parameter (varchar UUID), bukan angka. Jangan
  // z.number() — frontend mengirim id string sehingga z.number() menolaknya.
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
});

export type CreateDaftarblDto = z.infer<typeof CreateDaftarblSchema>;
