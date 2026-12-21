import { z } from 'zod';
import { formatDateToSQL } from 'src/utils/utils.service';

/** numeric(18,2): maksimal 16 digit sebelum titik desimal, 2 digit sesudahnya. */
const NOMINAL_PATTERN = /^\d{1,16}(\.\d{1,2})?$/;

/**
 * Nominal tiba sebagai teks terformat dari InputCurrency ("1,250,000.00") atau
 * angka. Mengembalikan teks angka baku dua desimal ("1250000.00"), atau null
 * bila bukan angka >= 0 yang muat di numeric(18,2). Dipakai DTO (validasi) dan
 * service (nilai yang disimpan), karena ZodValidationPipe mengembalikan nilai
 * mentah. Sengaja teks, bukan Number: numeric(18,2) melebihi presisi double
 * JavaScript (> 9e15), dan bentuknya sama dengan nilai numeric dari driver pg
 * sehingga hasChanges membandingkan apel dengan apel.
 */
export const normalizeNominal = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).trim().replace(/,/g, '');
  if (!NOMINAL_PATTERN.test(cleaned)) return null;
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

const nominalSchema = z
  .union([z.string(), z.number()], {
    required_error: 'NOMINAL WAJIB DIISI',
    invalid_type_error: 'NOMINAL WAJIB DIISI',
  })
  .superRefine((value, ctx) => {
    const raw = String(value).trim();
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
    } else if (normalizeNominal(raw) === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'NOMINAL HARUS ANGKA, MAKSIMAL 16 DIGIT DAN 2 DESIMAL',
      });
    }
  });

/**
 * Field form tarif biaya EMKL; aturan create dan update sama. Keempat id
 * referensi wajib (aturan aplikasi; di tabel tiga di antaranya boleh NULL).
 * Kombinasi kelima kolom kunci dicek unik di TarifbiayaemklService, bukan di
 * sini, karena butuh trx dan id dari route.
 */
export const TarifbiayaemklFieldsSchema = z.object({
  biayaemkl_id: requiredText('BIAYA EMKL'),
  biayaemkl_text: z.string().nullable().optional(),
  pelayaran_id: requiredText('PELAYARAN'),
  pelayaran_text: z.string().nullable().optional(),
  container_id: requiredText('CONTAINER'),
  container_text: z.string().nullable().optional(),
  tujuankapal_id: requiredText('TUJUAN KAPAL'),
  tujuankapal_text: z.string().nullable().optional(),
  // Refine tetap jalan walau min(1) gagal; nilai kosong cukup dilaporkan
  // sekali sebagai WAJIB DIISI.
  tglberlaku: requiredText('TGL BERLAKU').refine(
    (value) => value === '' || formatDateToSQL(value) !== null,
    { message: 'TGL BERLAKU TIDAK VALID (DD-MM-YYYY)' },
  ),
  nominal: nominalSchema,
  keterangan: z.string().trim().nullable().optional(),
  // statusaktif menyimpan id parameter (varchar), bukan angka.
  statusaktif: requiredText('STATUS AKTIF'),
  statusaktif_text: z.string().nullable().optional(),
  modifiedby: z.string().nullable().optional(),
});

export const CreateTarifbiayaemklSchema = TarifbiayaemklFieldsSchema;

export type CreateTarifbiayaemklDto = z.infer<
  typeof CreateTarifbiayaemklSchema
>;
