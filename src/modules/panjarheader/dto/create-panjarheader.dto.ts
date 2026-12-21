import { z } from 'zod';
import { formatDateToSQL } from 'src/utils/utils.service';

/**
 * Batas angka estimasi/nominal detail: maksimal 16 digit sebelum titik
 * desimal, 2 digit sesudahnya (kolom `numeric` tanpa presisi, tetapi grid dan
 * laporan menampilkan dua desimal).
 */
const ANGKA_PATTERN = /^\d{1,16}(\.\d{1,2})?$/;

/**
 * Estimasi/nominal tiba sebagai teks terformat dari InputCurrency
 * ("100,000.00") atau angka. Mengembalikan teks angka baku dua desimal
 * ("100000.00"), atau null bila bukan angka >= 0 yang valid. Dipakai DTO
 * (validasi) dan service (nilai yang disimpan), karena ZodValidationPipe
 * mengembalikan nilai mentah. Sengaja teks, bukan Number/parseFloat: presisi
 * numeric PG tetap utuh, dan "12abc" ditolak (parseFloat akan menerimanya).
 */
export const normalizeAngka = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).trim().replace(/,/g, '');
  if (!ANGKA_PATTERN.test(cleaned)) return null;
  const [intPart, decPart = ''] = cleaned.split('.');
  return `${intPart.replace(/^0+(?=\d)/, '')}.${decPart.padEnd(2, '0')}`;
};

const requiredText = (label: string) =>
  z
    .string({
      required_error: `${label} WAJIB DIISI`,
      invalid_type_error: `${label} WAJIB DIISI`,
    })
    .trim()
    .min(1, { message: `${label} WAJIB DIISI` });

/** Estimasi/nominal: wajib, angka valid, lebih dari 0. */
const angkaPositif = (label: string) =>
  z
    .union([z.string(), z.number()], {
      required_error: `${label} WAJIB DIISI`,
      invalid_type_error: `${label} WAJIB DIISI`,
    })
    .superRefine((value, ctx) => {
      const raw = String(value).trim();
      const normalized = normalizeAngka(raw);
      if (raw === '') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} WAJIB DIISI`,
        });
      } else if (raw.startsWith('-')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} TIDAK BOLEH NEGATIF`,
        });
      } else if (normalized === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} HARUS ANGKA, MAKSIMAL 16 DIGIT DAN 2 DESIMAL`,
        });
      } else if (Number(normalized) === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} HARUS LEBIH DARI 0`,
        });
      }
    });

/** id baris: string (uuid v7 / id lama hasil migrasi), atau kosong untuk baris baru. */
const idBaris = z.union([z.string(), z.number()]).nullable().optional();

export const PanjarDetailSchema = z.object({
  id: idBaris,
  // Kolom bantu form (tidak disimpan dari body; service mengisinya sendiri).
  nobukti: z.string().nullable().optional(),
  panjar_id: idBaris,
  orderanmuatan_id: idBaris,
  orderanmuatan_nobukti: requiredText('ORDERAN MUATAN'),
  estimasi: angkaPositif('ESTIMASI'),
  nominal: angkaPositif('NOMINAL'),
  keterangan: z.string().trim().nullable().optional(),
  info: z.string().nullable().optional(),
});

export type PanjarDetailDto = z.infer<typeof PanjarDetailSchema>;

/**
 * Detail boleh kosong (header tanpa rincian = total 0). Array WAJIB dikirim:
 * array kosong berarti "hapus semua detail", jadi tidak boleh tertukar dengan
 * field yang lupa dikirim. Orderan yang sama dua kali dalam satu panjar ditolak
 * di baris keduanya.
 */
const detailsSchema = z
  .array(PanjarDetailSchema, {
    required_error: 'DETAIL WAJIB DIKIRIM',
    invalid_type_error: 'DETAIL WAJIB DIKIRIM',
  })
  .superRefine((rows, ctx) => {
    const seen = new Map<string, number>();
    rows.forEach((row, index) => {
      const key = String(row?.orderanmuatan_nobukti ?? '')
        .trim()
        .toUpperCase();
      if (!key) return;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'orderanmuatan_nobukti'],
          message: `ORDERAN MUATAN ${key} SUDAH ADA DI BARIS ${(seen.get(key) ?? 0) + 1}`,
        });
      } else {
        seen.set(key, index);
      }
    });
  });

/**
 * Field form Panjar Biaya; aturan create dan update sama. Nomor bukti tidak
 * diterima dari form: diterbitkan saat create (running number) dan tidak
 * berubah saat update.
 */
export const PanjarHeaderFieldsSchema = z.object({
  // Refine tetap jalan walau min(1) gagal; nilai kosong cukup dilaporkan
  // sekali sebagai WAJIB DIISI.
  tglbukti: requiredText('TGL BUKTI').refine(
    (value) => value === '' || formatDateToSQL(value) !== null,
    { message: 'TGL BUKTI TIDAK VALID (DD-MM-YYYY)' },
  ),
  jenisorder_id: requiredText('JENIS ORDER'),
  jenisorder_nama: z.string().nullable().optional(),
  biayaemkl_id: requiredText('BIAYA EMKL'),
  biayaemkl_nama: z.string().nullable().optional(),
  keterangan: requiredText('KETERANGAN'),
  details: detailsSchema,
  nobukti: z.string().nullable().optional(),
  info: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export const CreatePanjarHeaderSchema = PanjarHeaderFieldsSchema;

export type CreatePanjarHeaderDto = z.infer<typeof CreatePanjarHeaderSchema>;
