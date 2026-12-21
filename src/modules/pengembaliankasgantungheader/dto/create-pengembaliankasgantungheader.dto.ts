import { z } from 'zod';
import { formatDateToSQL } from 'src/utils/utils.service';

/**
 * Batas nominal: maksimal 16 digit sebelum titik desimal, 2 digit sesudahnya
 * (grid dan laporan menampilkan dua desimal).
 */
const NOMINAL_PATTERN = /^\d{1,16}(\.\d{1,2})?$/;

/**
 * Nominal tiba sebagai teks terformat dari InputCurrency ("100,000.00") atau
 * angka. Mengembalikan teks angka baku dua desimal ("100000.00"), atau null
 * bila bukan angka >= 0 yang valid. Dipakai DTO (validasi) dan service (nilai
 * yang disimpan), karena ZodValidationPipe mengembalikan nilai mentah. Sengaja
 * teks, bukan Number/parseFloat: presisi numeric PG tetap utuh, dan "12abc"
 * ditolak (parseFloat akan menerimanya).
 */
export const normalizeNominal = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).trim().replace(/,/g, '');
  if (!NOMINAL_PATTERN.test(cleaned)) return null;
  const [intPart, decPart = ''] = cleaned.split('.');
  return `${intPart.replace(/^0+(?=\d)/, '')}.${decPart.padEnd(2, '0')}`;
};

/**
 * Nomor bukti kas gantung satu baris detail. Baris yang dipilih dari lookup kas
 * gantung membawa nomornya di `nobukti`; payload grid sekarang mengirimnya
 * sebagai `kasgantung_nobukti`.
 */
export const kasgantungNobuktiOf = (row: {
  kasgantung_nobukti?: string | null;
  nobukti?: string | null;
}): string => String(row?.kasgantung_nobukti ?? row?.nobukti ?? '').trim();

const requiredText = (label: string) =>
  z
    .string({
      required_error: `${label} WAJIB DIISI`,
      invalid_type_error: `${label} WAJIB DIISI`,
    })
    .trim()
    .min(1, { message: `${label} WAJIB DIISI` });

const optionalText = z.string().nullable().optional();

/** Nominal: wajib, angka valid, lebih dari 0. */
const nominalPositif = z
  .union([z.string(), z.number()], {
    required_error: 'NOMINAL WAJIB DIISI',
    invalid_type_error: 'NOMINAL WAJIB DIISI',
  })
  .superRefine((value, ctx) => {
    const raw = String(value).trim();
    const normalized = normalizeNominal(raw);
    if (raw === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NOMINAL WAJIB DIISI',
      });
    } else if (raw.startsWith('-')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NOMINAL TIDAK BOLEH NEGATIF',
      });
    } else if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NOMINAL HARUS ANGKA, MAKSIMAL 16 DIGIT DAN 2 DESIMAL',
      });
    } else if (Number(normalized) === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NOMINAL HARUS LEBIH DARI 0',
      });
    }
  });

/**
 * Satu kas gantung yang dikembalikan. `id` dari grid adalah id baris lookup kas
 * gantung (bukan id detail) dan tidak dipakai; detail dikenali lewat nomor bukti
 * kas gantungnya.
 */
export const PengembalianKasGantungDetailSchema = z
  .object({
    id: z.union([z.string(), z.number()]).nullable().optional(),
    kasgantung_nobukti: optionalText,
    // Nama kolom baris lookup kas gantung (lihat kasgantungNobuktiOf).
    nobukti: optionalText,
    keterangan: optionalText,
    nominal: nominalPositif,
    info: optionalText,
  })
  .superRefine((row, ctx) => {
    if (!kasgantungNobuktiOf(row)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['kasgantung_nobukti'],
        message: 'NO BUKTI KAS GANTUNG WAJIB DIISI',
      });
    }
  });

export type PengembalianKasGantungDetailDto = z.infer<
  typeof PengembalianKasGantungDetailSchema
>;

/** Minimal satu kas gantung; kas gantung yang sama tidak boleh dua kali. */
const detailsSchema = z
  .array(PengembalianKasGantungDetailSchema, {
    required_error: 'DETAIL WAJIB DIISI',
    invalid_type_error: 'DETAIL WAJIB DIISI',
  })
  .min(1, { message: 'PILIH MINIMAL SATU KAS GANTUNG YANG DIKEMBALIKAN' })
  .superRefine((rows, ctx) => {
    const seen = new Map<string, number>();
    rows.forEach((row, index) => {
      const key = kasgantungNobuktiOf(row).toUpperCase();
      if (!key) return;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'kasgantung_nobukti'],
          message: `KAS GANTUNG ${key} SUDAH ADA DI BARIS ${(seen.get(key) ?? 0) + 1}`,
        });
      } else {
        seen.set(key, index);
      }
    });
  });

/**
 * Field form Pengembalian Kas Gantung; aturan create dan update sama. Nomor
 * bukti, bukti penerimaan, dan format nomor tidak diterima dari form: diterbitkan
 * saat create dan tidak berubah saat update. Kas/bank dan COA kas masuk dikunci
 * setelah create (service memakai nilai tersimpan saat update).
 */
export const PengembalianKasGantungHeaderFieldsSchema = z.object({
  // Refine tetap jalan walau min(1) gagal; nilai kosong cukup dilaporkan sekali.
  tglbukti: requiredText('TGL BUKTI').refine(
    (value) => value === '' || formatDateToSQL(value) !== null,
    { message: 'TGL BUKTI TIDAK VALID (DD-MM-YYYY)' },
  ),
  keterangan: optionalText,
  bank_id: requiredText('KAS/BANK'),
  relasi_id: optionalText,
  alatbayar_id: optionalText,
  coakasmasuk: optionalText,
  details: detailsSchema,
  // Kolom tampilan/turunan yang ikut terkirim dari form; tidak disimpan.
  nobukti: optionalText,
  penerimaan_nobukti: optionalText,
  statusformat: optionalText,
  bank_text: optionalText,
  bank_nama: optionalText,
  relasi_text: optionalText,
  relasi_nama: optionalText,
  alatbayar_text: optionalText,
  alatbayar_nama: optionalText,
  coakasmasuk_text: optionalText,
  coakasmasuk_nama: optionalText,
  info: optionalText,
  modifiedby: optionalText,
});

export const CreatePengembaliankasgantungheaderSchema =
  PengembalianKasGantungHeaderFieldsSchema;

export type CreatePengembaliankasgantungheaderDto = z.infer<
  typeof CreatePengembaliankasgantungheaderSchema
>;
