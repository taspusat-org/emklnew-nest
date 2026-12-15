import { z } from 'zod';
import { findRecordCI } from 'src/utils/utils.service';

// Pesan bentrok menyebut baris yang menabrak (keterangannya berisi nopolisi),
// supaya jelas yang ditolak itu trado LAIN — bukan baris yang sedang diisi.
export const pesanBentrok = (bentrok: any) => {
  const penunjuk = bentrok?.keterangan ?? bentrok?.id;
  return penunjuk
    ? `Trado dengan nama ini sudah ada: ${penunjuk}`
    : 'Trado dengan nama ini sudah ada';
};

export const CreateTradoSchema = z.object({
  nama: z
    .string()
    .trim()
    .min(1, { message: 'Nama Wajib Diisi' })
    .max(100)
    .superRefine(async (value, ctx) => {
      // Cek case-insensitive + trim: "TEST", "test", " test " dianggap sama.
      const bentrok = await findRecordCI('nama', value, 'trado');
      if (bentrok) {
        ctx.addIssue({ code: 'custom', message: pesanBentrok(bentrok) });
      }
    }),
  keterangan: z.string().trim().min(1, { message: 'Keterangan Wajib Diisi' }),
  // statusaktif menyimpan id parameter (varchar UUID), bukan angka. Jangan
  // z.number() — frontend mengirim id string sehingga z.number() menolaknya.
  statusaktif: z.string().min(1, { message: 'Status Aktif Wajib Diisi' }),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});
export type CreateTradoDto = z.infer<typeof CreateTradoSchema>;
