import { findRecordCI, isRecordExist } from 'src/utils/utils.service';
import { z } from 'zod';
import { pesanBentrok } from './create-trado.dto';

export const UpdateTradoSchema = z
  .object({
    // id & status* = varchar UUID, bukan angka. z.number() bikin self-exclude
    // di isRecordExist meleset (id UUID != angka) sehingga edit tanpa ganti
    // nama salah dianggap "nama sudah ada".
    id: z.string().nullable().optional(),
    // .max WAJIB sama dengan CreateTradoSchema (100); 255 membuat nama 101
    // karakter lolos lewat EDIT padahal ditolak saat ADD.
    nama: z.string().trim().min(1, { message: 'Nama Wajib Diisi' }).max(100),
    keterangan: z.string().trim().min(1, { message: 'Keterangan Wajib Diisi' }),
    // statusaktif menyimpan id parameter (varchar UUID), bukan angka. Jangan
    // z.number() — frontend mengirim id string sehingga z.number() menolaknya.
    // Constraint FK ke tabel parameter sudah di-drop (lihat
    // sql/drop-fk-modul-uji.sql), jadi id status aktif yang tidak ada TIDAK lagi
    // ditolak database. Pengecekannya pindah ke sini supaya tetap 400 dengan
    // pesan di field-nya, bukan tersimpan diam-diam.
    statusaktif: z
      .string()
      .trim()
      .min(1, { message: 'Status Aktif Wajib Diisi' })
      .refine(async (v) => await isRecordExist('id', v, 'parameter'), {
        message: 'Status Aktif tidak valid',
      }),
    statusaktif_text: z.string().nullable().optional(),
    modifiedby: z.string().nullable().optional(),
  })
  .superRefine(async (data, ctx) => {
    // Cek case-insensitive + trim (kecuali baris ini sendiri via data.id),
    // seragam dengan form add. "TEST", "test", " test " dianggap sama.
    const bentrok = await findRecordCI(
      'nama',
      data.nama,
      'trado',
      data.id ?? undefined,
    );
    if (bentrok) {
      ctx.addIssue({
        path: ['nama'],
        code: 'custom',
        message: pesanBentrok(bentrok),
      });
    }
  });
export type UpdateTradoDto = z.infer<typeof UpdateTradoSchema>;
