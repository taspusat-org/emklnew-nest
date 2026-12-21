import { z } from 'zod';

/**
 * Payload cetak laporan Cabang (background job). Sama dengan state
 * `filters` grid frontend; `page`/`limit` tidak dipakai.
 */
export const ReportCabangSchema = z.object({
  mrtName: z.string().min(1, { message: 'mrtName wajib diisi' }),
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
  judullaporan: z.string().optional(),
});

export type ReportCabangDto = z.infer<typeof ReportCabangSchema>;
