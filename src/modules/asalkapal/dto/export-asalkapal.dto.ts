import { z } from 'zod';

/**
 * Payload export Excel Asal Kapal (background job). Sama dengan state
 * `filters` grid frontend; `page`/`limit` tidak dipakai karena export
 * mengambil seluruh baris yang lolos filter.
 */
export const ExportAsalKapalSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportAsalKapalDto = z.infer<typeof ExportAsalKapalSchema>;
