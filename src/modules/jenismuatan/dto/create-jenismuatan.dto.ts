import { z } from 'zod';
import { isRecordExistCI } from 'src/utils/utils.service';

// Kolom nama bertipe text di PG; batas 100 karakter adalah aturan form (sama dengan frontend).
export const CreateJenisMuatanSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, { message: 'NAMA WAJIB DIISI' })
    .max(100, { message: 'NAMA MAKSIMAL 100 KARAKTER' })
    .refine(
      async (value) => !(await isRecordExistCI('nama', value, 'jenismuatan')),
      { message: 'JENIS MUATAN DENGAN NAMA INI SUDAH ADA' },
    ),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),
  // statusaktif menyimpan id parameter (varchar), bukan angka.
  statusaktif: z.string().min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type CreateJenisMuatanDto = z.infer<typeof CreateJenisMuatanSchema>;
