import { z } from 'zod';

/**
 * Payload export Excel Container (background job). Bentuknya sama dengan state
 * filter grid; export selalu mengambil SELURUH baris yang lolos filter.
 */
export const ExportContainerSchema = z.object({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportContainerDto = z.infer<typeof ExportContainerSchema>;
