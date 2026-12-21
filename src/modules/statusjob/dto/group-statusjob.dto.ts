import { z } from 'zod';
import { formatDateToSQL } from 'src/utils/utils.service';

export const requiredText = (label: string) =>
  z
    .string({
      required_error: `${label} WAJIB DIISI`,
      invalid_type_error: `${label} WAJIB DIISI`,
    })
    .trim()
    .min(1, { message: `${label} WAJIB DIISI` });

/** Tanggal DD-MM-YYYY (atau ISO) yang valid; kosong dilaporkan sekali sebagai WAJIB DIISI. */
export const tanggalStatus = requiredText('TANGGAL').refine(
  (value) => value === '' || formatDateToSQL(value) !== null,
  { message: 'TANGGAL TIDAK VALID (DD-MM-YYYY)' },
);

/**
 * Satu kelompok status job = (tglstatus, jenisorder_id, statusjob). Dipakai
 * form simpan, delete, check-validation, report, dan export. `jenisorder_id`
 * dan `statusjob` berupa id teks (uuid v7 berawalan kode cabang), bukan angka.
 */
export const GroupStatusjobSchema = z.object({
  tglstatus: tanggalStatus,
  jenisorder_id: requiredText('JENIS ORDERAN'),
  statusjob: requiredText('JENIS STATUS JOB'),
});

export type GroupStatusjobDto = z.infer<typeof GroupStatusjobSchema>;
