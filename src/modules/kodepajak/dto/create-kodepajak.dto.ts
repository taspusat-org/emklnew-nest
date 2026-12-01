import { z } from 'zod';
import { isRecordExistCI } from 'src/utils/utils.service';

// Panjang maksimal kode = varchar(6) di migration 20261123000001_create_kodepajak.
export const CreateKodePajakSchema = z.object({
  kode: z
    .string()
    .trim()
    .min(1, { message: 'KODE WAJIB DIISI' })
    .max(6, { message: 'KODE MAKSIMAL 6 KARAKTER' })
    .refine(
      async (value) => !(await isRecordExistCI('kode', value, 'kodepajak')),
      { message: 'KODE PAJAK DENGAN KODE INI SUDAH ADA' },
    ),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),
  // statusaktif menyimpan id parameter (varchar), bukan angka.
  statusaktif: z.string().min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type CreateKodePajakDto = z.infer<typeof CreateKodePajakSchema>;
