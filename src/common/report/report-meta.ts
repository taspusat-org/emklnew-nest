export interface ReportMetaOptions {
  username: string;
  judullaporan?: string;
  defaultTitle: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Tambahkan kolom header laporan (judul, user cetak, waktu cetak) ke tiap baris. */
export function withReportMeta<T extends object>(
  rows: T[],
  { username, judullaporan, defaultTitle }: ReportMetaOptions,
) {
  const now = new Date();
  const tglcetak =
    `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return rows.map((row) => ({
    ...row,
    judullaporan: judullaporan ?? defaultTitle,
    usercetak: username,
    tglcetak,
    judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
  }));
}
