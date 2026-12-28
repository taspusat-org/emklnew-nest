# TEXT MODE (cetak dot-matrix) — sisi backend

Baca file ini **sebelum menyentuh apa pun yang berhubungan dengan text mode**,
template `*TEXT.mrt`, atau `mrt-converter` di repo ini.

Gambaran utuhnya (termasuk sisi UI, designer, dan Print Agent) ada di
`TEXT-MODE.md` pada repo frontend `emklnew-next`. Repo ini mengerjakan bagian
yang paling menentukan: **menyimpan template dan merakit byte ESC/P-nya.**

## Aturan yang tidak bisa dinegosiasikan

1. **Semua template `.mrt` tinggal di sini**, folder `reports/` di root repo.
   Frontend tidak lagi menyimpan `.mrt` untuk modul yang memakai job report.
2. **Nama template TEXT lewat konvensi, tidak pernah didaftarkan.**
   `textMrtNameFor()` di `src/common/report/report-job.service.ts`:
   `LaporanKasGantung.mrt` → `LaporanKasGantungTEXT.mrt`. Taruh file TEXT-nya
   di `reports/`, dan text mode hidup sendiri — controller & service modul
   TIDAK berubah satu baris pun. Jangan kembalikan ke pendaftaran manual.
3. **Satu karakter = satu byte.** `exportTextMode` menulis byte satu per satu;
   jangan diganti `Buffer.from(isi, 'utf8')`. Satu karakter di atas 0x7F
   menggeser seluruh kolom sesudahnya dan cetakan meleset dari form pra-cetak.
   Karakter di atas 0xFF diganti `?`.
4. **`src/common/report/mrt-converter.js` harus byte-identik** dengan
   `lib/utils/mrt-converter.js` di frontend. Kalau salah satu diubah, salin
   ulang seluruh file dan naikkan `MRT_CONVERTER_VERSION` di keduanya —
   designer membandingkan versinya dan memperingatkan kalau menyimpang.
5. File itu `.js` di proyek TypeScript, jadi **terdaftar sebagai asset di
   `nest-cli.json`**. Tanpa itu dia tidak ikut ter-copy ke `dist` dan
   `require`-nya gagal di produksi. Jangan hapus entri itu.

## Kontrak yang dipegang frontend

Request-nya TIDAK berubah dari report biasa:

```
POST /<modul>/report   { mrtName, id, judullaporan }   ->  { jobId }
```

Yang bertambah hanya payload `report:progress` saat selesai — semuanya
**opsional**, dan hanya terisi kalau template TEXT-nya ada:

```jsonc
{ "status": "done", "percent": 100,
  "downloadUrl":    "/report/download/{jobId}",       // PDF grafis, lihat di bawah
  "textUrl":        "/report/download/{jobId}/text",  // .txt ESC/P
  "paperWidthMm":   215.9,
  "paperHeightMm":  139.7 }
```

`paperWidthMm`/`paperHeightMm` = ukuran halaman template. Print Agent memakainya
sebagai panjang halaman & margin kanan di dot-matrix, dan sebagai ukuran kertas
saat printernya laser/inkjet. Tanpa itu agent memakai kertas bawaan printer.

**Endpoint unduh:** `GET /report/download/:jobId/:artifact?`
`artifact` kosong = PDF utama (perilaku lama semua modul). Job yang punya
artifact tambahan **tidak dihapus setelah diunduh** — satu job melayani dua
berkas, sisanya mengandalkan TTL job store.

**PDF grafis ditunda di job text mode.** Tab Text yang pertama tampil, jadi job
hanya merender .txt-nya; PDF baru dirender saat `downloadUrl` diunduh pertama
kali (tab Grafis dibuka), lalu hasilnya dipakai ulang. Karena itu data laporan
ikut tersimpan bersama job sampai TTL-nya habis. Modul tanpa template TEXT
tetap merender PDF di dalam job.

**Endpoint template (untuk designer):** `GET/POST /report/template/:name`,
keduanya di balik `AuthGuard`. POST menerima `{ content, draft? }` —
`draft: true` menyimpan ke `tmp/designer-drafts/` (sudah di-gitignore) dan
TIDAK menyentuh template yang dipakai mencetak. Itu tujuan autosave Stimulsoft,
yang menembak sendiri tiap beberapa menit; tanpa pemisahan ini laporan ikut
berubah walau user cuma membuka designer. Simpanan sungguhan membuang draft-nya,
dan GET mengembalikan draft yang masih ada supaya designer bisa melanjutkannya.
**POST ditolak di production** — menulis file
template di server lewat HTTP tidak sebanding risikonya; desain template di
lingkungan dev dan ikutkan `.mrt`-nya pada rilis.

**Endpoint data designer:** `GET /report/job/:jobId/data` (AuthGuard) —
mengembalikan `{ mrtName, textMrtName, tables }` milik job itu, supaya designer
memakai data yang PERSIS dirender, bukan hasil fetch ulang. Dataset-nya hanya
disimpan di job saat `DESIGNER_ENABLED` (non-production), dan ikut terhapus
bersama TTL job store. Di production endpoint ini menolak dengan 403.

## Kalau text mode gagal

Kegagalan jalur text **tidak boleh** membatalkan laporan: PDF grafisnya langsung
dirender, hanya tab Text Mode yang tidak muncul. Lihat `try/catch` di
`report-job.service.ts` — pertahankan perilaku itu.

## File yang terlibat

| File | Isi |
| --- | --- |
| `src/common/report/mrt-converter.js` | Mesin konversi (teks Stimulsoft → ESC/P). Salinan dari frontend. |
| `src/common/report/report-pdf.service.ts` | `renderReport` + `generatePdf` + `generateTextMode` + `TEXT_MODE_DEFAULTS` + ukuran kertas. |
| `src/common/report/report-job.service.ts` | `textMrtNameFor`, deteksi template, artifact text, penundaan PDF. |
| `src/common/report/report-job.store.ts` | Penyimpanan artifact per job. |
| `src/common/report/report.controller.ts` | Unduh PDF / text. |
| `src/common/report/report-template.controller.ts` | Baca & simpan `.mrt` untuk designer. |
| `reports/*.mrt` | Template. `<Nama>TEXT.mrt` = versi dot-matrix. |

## Setelan cetak

`TEXT_MODE_DEFAULTS` di `report-pdf.service.ts` — 33 baris/form, 12 CPI,
`tableBodyRows: [6, 3]`. **Inilah yang mengikat saat mencetak**; frontend
hanya memakai salinannya untuk pratinjau, dan nilainya ikut dikirim lewat
`GET /report/template/:name` supaya pratinjau memakai angka yang sama.
Kalau satu modul butuh beda, kirim `textModeOptions` saat memanggil
`ReportJobService.start()` — jangan hardcode di modul.
