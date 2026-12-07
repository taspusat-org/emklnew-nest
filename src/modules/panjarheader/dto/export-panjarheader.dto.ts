import { z } from 'zod';

/**
 * Payload export Excel Panjar Biaya (background job). Bentuknya sama dengan
 * state filter grid: search global + filter per kolom + periode
 * (`filters.tglDari` / `filters.tglSampai`, DD-MM-YYYY) + sort. Export selalu
 * mengambil SELURUH baris yang lolos filter, bukan hanya halaman yang tampil.
 */
export const ExportPanjarheaderSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportPanjarheaderDto = z.infer<typeof ExportPanjarheaderSchema>;
