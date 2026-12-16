import { z } from 'zod';
import { toNumeric } from 'src/utils/utils.service';

// cabang_id, container_id & statusaktif = id varchar (uuid), bukan angka.
// nominal boleh string ber-format ribuan dari InputCurrency ("30,000.00").
export const CreateAsalKapalSchema = z.object({
  cabang_id: z.string().trim().min(1, { message: 'CABANG WAJIB DIISI' }),
  cabang: z.string().nullable().optional(),

  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),

  nominal: z
    .union([z.string(), z.number()], {
      errorMap: () => ({ message: 'NOMINAL WAJIB DIISI' }),
    })
    .refine((value) => toNumeric(value) !== null, {
      message: 'NOMINAL WAJIB DIISI',
    }),

  container_id: z.string().trim().min(1, { message: 'CONTAINER WAJIB DIISI' }),
  container: z.string().nullable().optional(),

  statusaktif: z
    .string()
    .trim()
    .min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  text: z.string().nullable().optional(),

  info: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type CreateAsalKapalDto = z.infer<typeof CreateAsalKapalSchema>;
