import { z } from 'zod';
import { GroupStatusjobSchema, requiredText } from './group-statusjob.dto';

/** Satu job (orderan muatan) di dalam kelompok status. */
export const StatusJobDetailSchema = z.object({
  // id baris statusjob yang sudah tersimpan; kosong untuk baris baru.
  id: z.string().nullable().optional(),
  // id orderan muatan.
  job: requiredText('NO JOB'),
  job_nama: z.string().nullable().optional(),
  keterangan: requiredText('KETERANGAN'),
});

export type StatusJobDetailDto = z.infer<typeof StatusJobDetailSchema>;

/**
 * Detail minimal 1 baris (kelompok tanpa job tidak ada; menghapus semua
 * job = hapus kelompok). Job yang sama dua kali dalam satu kelompok ditolak di
 * baris keduanya.
 */
const detailsSchema = z
  .array(StatusJobDetailSchema, {
    required_error: 'DETAIL WAJIB DIKIRIM',
    invalid_type_error: 'DETAIL WAJIB DIKIRIM',
  })
  .min(1, { message: 'DETAIL MINIMAL 1 BARIS' })
  .superRefine((rows, ctx) => {
    const seen = new Map<string, number>();
    rows.forEach((row, index) => {
      const key = String(row?.job ?? '').trim();
      if (!key) return;
      if (seen.has(key)) {
        const label = String(row?.job_nama ?? key).toUpperCase();
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'job'],
          message: `JOB ${label} SUDAH ADA DI BARIS ${(seen.get(key) ?? 0) + 1}`,
        });
      } else {
        seen.set(key, index);
      }
    });
  });

/**
 * Field form Status Job; aturan create dan update sama. ZodValidationPipe
 * mengembalikan nilai MENTAH, jadi field konteks grid (search, filters,
 * sortBy, sortDirection, limit) tetap sampai ke service tanpa dideklarasikan.
 */
export const StatusJobFieldsSchema = GroupStatusjobSchema.extend({
  jenisorder_nama: z.string().nullable().optional(),
  statusjob_nama: z.string().nullable().optional(),
  details: detailsSchema,
  modifiedby: z.string().nullable().optional(),
});

export const CreateStatusjobSchema = StatusJobFieldsSchema;

export type CreateStatusjobDto = z.infer<typeof CreateStatusjobSchema>;
