import { z } from 'zod';

/**
 * Payload export Excel Tarif Biaya EMKL (background job). Bentuknya sama dengan
 * state filter grid; export selalu mengambil SELURUH baris yang lolos filter.
 */
export const ExportTarifbiayaemklSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportTarifbiayaemklDto = z.infer<
  typeof ExportTarifbiayaemklSchema
>;
