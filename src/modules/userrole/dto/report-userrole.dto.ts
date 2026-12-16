import { z } from 'zod';

/**
 * Payload cetak User Role (background job).
 *
 * `userId` WAJIB: userrole tabel pivot, barisnya hanya berarti dalam konteks
 * satu user. Tanpa pagar ini cetak dari layar satu user akan memuat role
 * milik semua user.
 */
export const ReportUserroleSchema = z.object({
  mrtName: z
    .string({ required_error: 'Template laporan wajib diisi' })
    .min(1, { message: 'Template laporan wajib diisi' }),
  userId: z
    .string({ required_error: 'User wajib dipilih' })
    .min(1, { message: 'User wajib dipilih' }),
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
  judullaporan: z.string().optional(),
});

export type ReportUserroleDto = z.infer<typeof ReportUserroleSchema>;
