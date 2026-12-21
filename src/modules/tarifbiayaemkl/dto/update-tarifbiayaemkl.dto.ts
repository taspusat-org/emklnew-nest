import { z } from 'zod';
import { TarifbiayaemklFieldsSchema } from './create-tarifbiayaemkl.dto';

// Aturan sama dengan create. Cek unik kombinasi dilakukan di
// TarifbiayaemklService.update() memakai trx + id dari route (bukan id di body).
export const UpdateTarifbiayaemklSchema = TarifbiayaemklFieldsSchema.extend({
  id: z.string().nullable().optional(),
});

export type UpdateTarifbiayaemklDto = z.infer<
  typeof UpdateTarifbiayaemklSchema
>;
