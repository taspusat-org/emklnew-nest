import { z } from 'zod';

/**
 * Payload export Excel Cabang (background job). Sama dengan state `filters`
 * grid frontend; `page`/`limit` tidak dipakai karena export mengambil seluruh
 * baris yang lolos filter.
 */
export const ExportCabangSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportCabangDto = z.infer<typeof ExportCabangSchema>;
