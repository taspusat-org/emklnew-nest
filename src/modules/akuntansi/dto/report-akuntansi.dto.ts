import { z } from 'zod';

/**
 * Payload cetak laporan Akuntansi (background job). Sama dengan state
 * `filters` grid frontend; `page`/`limit` tidak dipakai.
 */
export const ReportAkuntansiSchema = z.object({
  mrtName: z.string().min(1, { message: 'mrtName wajib diisi' }),
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
  judullaporan: z.string().optional(),
});

export type ReportAkuntansiDto = z.infer<typeof ReportAkuntansiSchema>;
