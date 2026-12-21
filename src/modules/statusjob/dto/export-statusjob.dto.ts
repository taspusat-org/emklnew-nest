import { z } from 'zod';
import { GroupStatusjobSchema } from './group-statusjob.dto';

/**
 * Payload export Excel Status Job (background job): satu kelompok
 * (tglstatus + jenisorder_id + statusjob) beserta filter kolom detail & sort
 * yang sedang tampil di grid detail. Export mengambil SELURUH job kelompok itu
 * yang lolos filter.
 */
export const ExportStatusjobSchema = GroupStatusjobSchema.extend({
  search: z.string().optional(),
  filters: z.record(z.union([z.string(), z.number()]).nullable()).optional(),
  sortBy: z.string().optional(),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

export type ExportStatusjobDto = z.infer<typeof ExportStatusjobSchema>;
