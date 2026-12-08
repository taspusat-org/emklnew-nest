import { z } from 'zod';
import { zodNumberField } from 'src/utils/field-helpers';

// NOTE: uniqueness check (nama) dipindah ke service.update() supaya
// dijalankan DI DALAM transaction yg sudah pegang applock — kalau di sini
// (Zod pipe) dia query karyawan di luar trx dan kena lock conflict dari
// row yg sedang di-UPDATE oleh request lain, sehingga pipe nyangkut ~10s
// dan request 2 tidak pernah dapat error 1222.
export const UpdateKaryawanSchema = z.object({
  // id & relasi (lookup/status) = varchar UUID, bukan angka.
  id: z.string().optional(),
  jabatan_id: z.string().nullable().optional(),
  jabatan_id_text: z.string().nullable().optional(),
  kodeabsen: z
    .string()
    .trim()
    .max(200, { message: 'KODEABSEN MAKSIMAL 200 KARAKTER' })
    .nullable()
    .optional(),
  karyawan_id: z.string().nullable().optional(),
  karyawan_id_text: z.string().nullable().optional(),
  nama: z.string().trim().nullable().optional(),
  keterangan: z.string().trim().nullable().optional(),
  statusaktif: z.string().nullable().optional(),
  statusaktif_text: z.string().nullable().optional(),
  absen_id: zodNumberField('ABSEN', { required: false, integer: true }),

  info: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export type UpdateKaryawanDto = z.infer<typeof UpdateKaryawanSchema>;
