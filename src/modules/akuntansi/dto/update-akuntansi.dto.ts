import { z } from 'zod';
import { BaseAkuntansiSchema } from './create-akuntansi.dto';

// Keunikan nama dicek di AkuntansiService.update() di dalam transaksi
// (mengecualikan barisnya sendiri), bukan di pipe.
export const UpdateAkuntansiSchema = BaseAkuntansiSchema.extend({
  id: z.string().optional(),
});

export type UpdateAkuntansiDto = z.infer<typeof UpdateAkuntansiSchema>;
