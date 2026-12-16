import { z } from 'zod';

// Aturan sama dengan create, tanpa cek unik async: cek unik dilakukan di
// JenisMuatanService.update() memakai trx + id dari route (bukan id di body).
export const UpdateJenisMuatanSchema = z.object({
  id: z.string().nullable().optional(),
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

export type UpdateJenisMuatanDto = z.infer<typeof UpdateJenisMuatanSchema>;
