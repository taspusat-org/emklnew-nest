import { z } from 'zod';

/**
 * Payload export Excel User Role (background job).
 *
 * Bentuknya sama dengan state filter grid (search global + filter per kolom +
 * sort), ditambah `userId` yang WAJIB — lihat ReportUserroleSchema. `page` dan
 * `limit` tidak dipakai: export mengambil SELURUH baris yang lolos filter.
 */
export const ExportUserroleSchema = z.object({
  userId: z
    .string({ required_error: 'User wajib dipilih' })
    .min(1, { message: 'User wajib dipilih' }),
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportUserroleDto = z.infer<typeof ExportUserroleSchema>;
