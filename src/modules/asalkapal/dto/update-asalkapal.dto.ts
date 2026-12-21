import { z } from 'zod';
import { CreateAsalKapalSchema } from './create-asalkapal.dto';

export const UpdateAsalKapalSchema = CreateAsalKapalSchema.extend({
  id: z.string().optional(),
});

export type UpdateAsalKapalDto = z.infer<typeof UpdateAsalKapalSchema>;
