import { z } from 'zod';

/**
 * Payload export Excel Shipper Prospek (background job).
 *
 * Bentuknya sama dengan state `filters` di grid frontend. `page` dan `limit`
 * tidak dipakai: export selalu mengambil SELURUH baris yang lolos filter,
 * bukan hanya halaman yang sedang tampil.
 */
export const ExportShipperprospekSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportShipperprospekDto = z.infer<
  typeof ExportShipperprospekSchema
>;
