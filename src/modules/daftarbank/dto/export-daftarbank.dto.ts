import { z } from 'zod';

/**
 * Payload export Excel Daftar Bank (background job). Bentuknya sama dengan
 * state filter grid; export selalu mengambil SELURUH baris yang lolos filter.
 */
export const ExportDaftarBankSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportDaftarBankDto = z.infer<typeof ExportDaftarBankSchema>;
