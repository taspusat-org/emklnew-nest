import { z } from 'zod';

/**
 * Cetak satu bukti panjar (header + rincian) di background. `id` adalah id
 * header (teks: uuid v7 berawalan kode cabang, atau id lama hasil migrasi).
 */
export const ReportPanjarheaderSchema = z.object({
  mrtName: z
    .string()
    .min(1, { message: 'mrtName wajib diisi' })
    .regex(/^[\w-]+\.mrt$/, { message: 'mrtName harus nama file .mrt' }),
  id: z
    .string({
      required_error: 'id wajib diisi',
      invalid_type_error: 'id wajib diisi',
    })
    .trim()
    .min(1, { message: 'id wajib diisi' }),
  judullaporan: z.string().optional(),
});

export type ReportPanjarheaderDto = z.infer<typeof ReportPanjarheaderSchema>;
