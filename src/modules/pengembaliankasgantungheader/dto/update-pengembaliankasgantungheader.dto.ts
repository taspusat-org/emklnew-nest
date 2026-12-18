import { z } from 'zod';
import { PengembalianKasGantungHeaderFieldsSchema } from './create-pengembaliankasgantungheader.dto';

// Aturan sama dengan create. id header diambil dari route, bukan dari body.
export const UpdatePengembaliankasgantungheaderSchema =
  PengembalianKasGantungHeaderFieldsSchema.extend({
    id: z.union([z.string(), z.number()]).nullable().optional(),
  });

export type UpdatePengembaliankasgantungheaderDto = z.infer<
  typeof UpdatePengembaliankasgantungheaderSchema
>;
