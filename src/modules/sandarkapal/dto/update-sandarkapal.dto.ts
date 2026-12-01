import { z } from 'zod';

// Aturan sama dengan create, tanpa cek unik async: cek unik dilakukan di
// SandarkapalService.update() memakai trx + id dari route.
export const UpdateSandarkapalSchema = z.object({
  id: z.string().optional(),
  nama: z
    .string()
    .trim()
    .min(1, { message: 'NAMA WAJIB DIISI' })
    .max(100, { message: 'NAMA MAKSIMAL 100 KARAKTER' }),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),
  statusaktif: z.string().min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type UpdateSandarkapalDto = z.infer<typeof UpdateSandarkapalSchema>;
