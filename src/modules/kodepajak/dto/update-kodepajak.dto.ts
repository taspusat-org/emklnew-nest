import { z } from 'zod';

// Aturan sama dengan create, tanpa cek unik async: cek unik dilakukan di
// KodePajakService.update() memakai trx + id dari route (bukan id di body).
export const UpdateKodePajakSchema = z.object({
  id: z.string().nullable().optional(),
  kode: z
    .string()
    .trim()
    .min(1, { message: 'KODE WAJIB DIISI' })
    .max(6, { message: 'KODE MAKSIMAL 6 KARAKTER' }),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),
  statusaktif: z.string().min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type UpdateKodePajakDto = z.infer<typeof UpdateKodePajakSchema>;
