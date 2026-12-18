import { z } from 'zod';
import { isRecordExistCI } from 'src/utils/utils.service';

// statusaktif = id parameter (varchar uuid), bukan angka.
// Dasar bersama create & update. Keunikan nama TIDAK dicek di sini: update
// harus mengecualikan barisnya sendiri, dan cek dalam transaksi lebih aman.
export const BaseAkuntansiSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, { message: 'NAMA WAJIB DIISI' })
    .max(100, { message: 'NAMA MAKSIMAL 100 KARAKTER' }),
  keterangan: z.string().trim().min(1, { message: 'KETERANGAN WAJIB DIISI' }),

  statusaktif: z
    .string()
    .trim()
    .min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  text: z.string().nullable().optional(),

  info: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export const CreateAkuntansiSchema = BaseAkuntansiSchema.extend({
  nama: BaseAkuntansiSchema.shape.nama.refine(
    async (value) => !(await isRecordExistCI('nama', value, 'akuntansi')),
    { message: 'Akuntansi dengan nama ini sudah ada' },
  ),
});

export type CreateAkuntansiDto = z.infer<typeof CreateAkuntansiSchema>;
