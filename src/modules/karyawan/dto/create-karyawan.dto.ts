import { z } from 'zod';
import { isRecordExistCI } from 'src/utils/utils.service';
import { zodNumberField } from 'src/utils/field-helpers';
export const CreateKaryawanSchema = z.object({
  // jabatan_id menyimpan jabatan.id (varchar), bukan angka. Jangan z.number()
  // — frontend mengirim id string sehingga z.number() menolaknya.
  jabatan_id: z.string().nullable().optional(),
  jabatan_id_text: z.string().nullable().optional(),
  kodeabsen: z
    .string()
    .trim()
    .max(200, { message: 'KODEABSEN MAKSIMAL 200 KARAKTER' })
    .nullable()
    .optional(),

  // karyawan_id menyimpan karyawan.id (varchar), bukan angka. Jangan z.number()
  // — frontend mengirim id string sehingga z.number() menolaknya.
  karyawan_id: z.string().nullable().optional(),
  karyawan_id_text: z.string().nullable().optional(),
  nama: z
    .string()
    .trim()
    .refine(
      async (value) => {
        if (!value) return true;
        const exists = await isRecordExistCI('nama', value, 'karyawan');
        return !exists; // Validasi jika nama sudah ada
      },
      {
        message: 'Karyawan dengan nama ini sudah ada',
      },
    )
    .nullable()
    .optional(),
  keterangan: z.string().trim().nullable().optional(),

  // statusaktif menyimpan id parameter (varchar), bukan angka. Jangan z.number()
  // — frontend mengirim id string sehingga z.number() menolaknya.
  statusaktif: z.string().nullable().optional(),
  statusaktif_text: z.string().nullable().optional(),
  absen_id: zodNumberField('ABSEN', { required: false, integer: true }),

  info: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type CreateKaryawanDto = z.infer<typeof CreateKaryawanSchema>;
