import { z } from 'zod';
import { StatusJobFieldsSchema } from './create-statusjob.dto';

// Aturan sama dengan create. Tanggal kelompok diambil dari route (:tglstatus);
// service menolak bila tanggal di body berbeda.
export const UpdateStatusjobSchema = StatusJobFieldsSchema;

export type UpdateStatusjobDto = z.infer<typeof UpdateStatusjobSchema>;
