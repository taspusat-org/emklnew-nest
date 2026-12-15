import { z } from 'zod';
import { isRecordExistCI } from 'src/utils/utils.service';

export const CreateSandarkapalSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, { message: 'NAMA WAJIB DIISI' })
    .max(100, { message: 'NAMA MAKSIMAL 100 KARAKTER' })
    .refine(
      async (value) => !(await isRecordExistCI('nama', value, 'sandarkapal')),
      { message: 'SANDAR KAPAL DENGAN NAMA INI SUDAH ADA' },
    ),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),
  // statusaktif menyimpan id parameter (varchar), bukan angka.
  statusaktif: z.string().min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type CreateSandarkapalDto = z.infer<typeof CreateSandarkapalSchema>;
