import { z } from 'zod';

export const ExportKapalSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportKapalDto = z.infer<typeof ExportKapalSchema>;
