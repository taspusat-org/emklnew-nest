import { z } from 'zod';

/**
 * Payload cetak Shipper Prospek (background job). Bentuknya sama dengan state
 * `filters` di grid frontend (search global + filter per kolom + sort):
 * laporan selalu mengikuti apa yang sedang tampil di grid.
 */
export const ReportShipperprospekSchema = z.object({
  mrtName: z.string().min(1, { message: 'Template laporan wajib diisi' }),
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
  judullaporan: z.string().optional(),
});

export type ReportShipperprospekDto = z.infer<
  typeof ReportShipperprospekSchema
>;
