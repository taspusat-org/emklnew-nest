import { z } from 'zod';

const optionalText = z.string().nullable().optional();

// statusrelasi, statustitip, statusaktif & titipcabang_id = id varchar (uuid),
// coa* = kode akunpusat.coa. Semuanya string, bukan angka.
export const CreateRelasiSchema = z.object({
  statusrelasi: z
    .string({ required_error: 'STATUS RELASI WAJIB DIISI' })
    .trim()
    .min(1, { message: 'STATUS RELASI WAJIB DIISI' }),
  statusrelasi_text: optionalText,

  nama: z
    .string({ required_error: 'NAMA WAJIB DIISI' })
    .trim()
    .min(1, { message: 'NAMA WAJIB DIISI' }),

  coagiro: optionalText,
  coagiro_ket: optionalText,
  coapiutang: optionalText,
  coapiutang_ket: optionalText,
  coahutang: optionalText,
  coahutang_ket: optionalText,

  statustitip: optionalText,
  statustitip_text: optionalText,
  titipcabang_id: optionalText,
  titipcabang: optionalText,

  alamat: optionalText,
  npwp: optionalText,
  namapajak: optionalText,
  alamatpajak: optionalText,

  statusaktif: z
    .string({ required_error: 'STATUS AKTIF WAJIB DIISI' })
    .trim()
    .min(1, { message: 'STATUS AKTIF WAJIB DIISI' }),
  statusaktif_text: optionalText,

  info: optionalText,
  modifiedby: optionalText,
});

export type CreateRelasiDto = z.infer<typeof CreateRelasiSchema>;
