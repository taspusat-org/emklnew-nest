import { z } from 'zod';
import { PanjarHeaderFieldsSchema } from './create-panjarheader.dto';

// Aturan sama dengan create. id header diambil dari route, bukan dari body.
export const UpdatePanjarHeaderSchema = PanjarHeaderFieldsSchema.extend({
  id: z.string().nullable().optional(),
});

export type UpdatePanjarHeaderDto = z.infer<typeof UpdatePanjarHeaderSchema>;
