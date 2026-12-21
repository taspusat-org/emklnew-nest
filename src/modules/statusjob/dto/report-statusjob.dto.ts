import { z } from 'zod';
import { ExportStatusjobSchema } from './export-statusjob.dto';

/** Cetak satu kelompok status job di background (PDF dari template .mrt). */
export const ReportStatusjobSchema = ExportStatusjobSchema.extend({
  mrtName: z
    .string()
    .min(1, { message: 'mrtName wajib diisi' })
    .regex(/^[\w-]+\.mrt$/, { message: 'mrtName harus nama file .mrt' }),
  judullaporan: z.string().optional(),
});

export type ReportStatusjobDto = z.infer<typeof ReportStatusjobSchema>;
