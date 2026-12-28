import { z } from 'zod';
import { isRecordExist, isRecordExistCI } from 'src/utils/utils.service';
export const CreateJenisOrderanSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, { message: 'Nama Wajib Diisi' })
    .max(100)
    .refine(
      async (value) => {
        const exists = await isRecordExistCI('nama', value, 'jenisorder');
        return !exists; // Validasi jika nama sudah ada
      },
      {
        message: 'Jenis Orderan dengan dengan nama ini sudah ada',
      },
    ),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN is required' }),

  // statusaktif menyimpan id parameter (varchar UUID), bukan angka. Jangan
  // z.number() — frontend mengirim id string sehingga z.number() menolaknya.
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
});

export type CreateJenisOrderanDto = z.infer<typeof CreateJenisOrderanSchema>;
