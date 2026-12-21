import { withReportMeta } from './report-meta';

describe('withReportMeta', () => {
  afterEach(() => jest.useRealTimers());

  it('menambahkan kolom header laporan ke tiap baris tanpa mengubah kolom asli', () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 5, 9, 7, 3));

    const rows = withReportMeta(
      [
        { id: '1', nama: 'A' },
        { id: '2', nama: 'B' },
      ],
      {
        username: 'tester',
        defaultTitle: 'Laporan Uji',
      },
    );

    expect(rows).toEqual([
      {
        id: '1',
        nama: 'A',
        judullaporan: 'Laporan Uji',
        usercetak: 'tester',
        tglcetak: '05-12-2026 09:07:03',
        judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
      },
      expect.objectContaining({ id: '2', nama: 'B' }),
    ]);
  });

  it('memakai judullaporan dari request bila ada', () => {
    const [row] = withReportMeta([{ id: '1' }], {
      username: 'tester',
      judullaporan: 'Judul Kustom',
      defaultTitle: 'Laporan Uji',
    });

    expect(row.judullaporan).toBe('Judul Kustom');
  });

  it('mengembalikan array kosong bila tidak ada baris', () => {
    expect(
      withReportMeta([], { username: 'tester', defaultTitle: 'Laporan Uji' }),
    ).toEqual([]);
  });
});
