import { z } from 'zod';
import { CreateRelasiSchema } from './create-relasi.dto';

export const UpdateRelasiSchema = CreateRelasiSchema.extend({
  id: z.string().optional(),
});

export type UpdateRelasiDto = z.infer<typeof UpdateRelasiSchema>;
