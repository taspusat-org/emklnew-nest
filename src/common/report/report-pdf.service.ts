import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { existsSync } from 'fs';
import * as path from 'path';

const STIMULSOFT_LICENSE_KEY =
  '6vJhGtLLLz2GNviWmUTrhSqnOItdDwjBylQzQcAOiHksEid1Z5nN/hHQewjPL/4/AvyNDbkXgG4Am2U6dyA8Ksinqp' +
  '6agGqoHp+1KM7oJE6CKQoPaV4cFbxKeYmKyyqjF1F1hZPDg4RXFcnEaYAPj/QLdRHR5ScQUcgxpDkBVw8XpueaSFBs' +
  'JVQs/daqfpFiipF1qfM9mtX96dlxid+K/2bKp+e5f5hJ8s2CZvvZYXJAGoeRd6iZfota7blbsgoLTeY/sMtPR2yutv' +
  'gE9TafuTEhj0aszGipI9PgH+A/i5GfSPAQel9kPQaIQiLw4fNblFZTXvcrTUjxsx0oyGYhXslAAogi3PILS/DpymQQ' +
  '0XskLbikFsk1hxoN5w9X+tq8WR6+T9giI03Wiqey+h8LNz6K35P2NJQ3WLn71mqOEb9YEUoKDReTzMLCA1yJoKia6Y' +
  'JuDgUf1qamN7rRICPVd0wQpinqLYjPpgNPiVqrkGW0CQPZ2SE2tN4uFRIWw45/IITQl0v9ClCkO/gwUtwtuugegrqs' +
  'e0EZ5j2V4a1XDmVuJaS33pAVLoUgK0M8RG72';

const REPORTS_DIR = () => path.join(process.cwd(), 'reports');

/**
 * Setelan cetak text-mode. Nilainya HARUS sama dengan TEXT_MODE_DEFAULTS di
 * frontend (components/custom-ui/CustomPrintText.tsx) — pratinjau di designer
 * memakai yang di sana, byte cetaknya memakai yang di sini.
 */
export interface TextModeOptions {
  /** Page length ESC C. 33 = form 5,5 inci @ 6 lpi. */
  linesPerPage?: number;
  /** Tinggi tetap blok tabel per halaman, mis. [isi tabel, kotak TTD]. */
  tableBodyRows?: number[];
  /** Pitch printer: 10, 12, 15, 17, 20 — lihat CPI_MODES di mrt-converter. */
  cpi?: number;
  /** zoomX export mengikuti CPI supaya grid karakter serapat pitch printer. */
  useZoomX?: boolean;
  /** Pertahankan baris kosong di dalam segmen data tabel. */
  preserveTableBlanks?: boolean;
}

/** Ukuran halaman template .mrt, dikirim ke Print Agent bersama byte cetak. */
export interface TextPaperSize {
  widthMm: number;
  heightMm: number;
}

export const TEXT_MODE_DEFAULTS: Required<TextModeOptions> = {
  linesPerPage: 33,
  tableBodyRows: [6, 3],
  cpi: 12,
  useZoomX: true,
  preserveTableBlanks: true,
};

/**
 * Converter-nya .js murni (salinan dari frontend), jadi dimuat lewat require
 * seperti stimulsoft di bawah — bukan import, karena tidak punya tipe.
 */
let converterCache: any = null;
function getConverter(): any {
  if (!converterCache) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    converterCache = require('./mrt-converter');
  }
  return converterCache;
}

/** Versi converter di sisi server, dikirim ke designer untuk dicocokkan. */
export const MRT_CONVERTER_VERSION: number =
  getConverter().MRT_CONVERTER_VERSION;

/** Hasil export Text bisa datang sebagai string, Uint8Array, atau ArrayBuffer. */
function decodeExportedText(data: any): string {
  if (typeof data === 'string') return data;
  if (data instanceof Uint8Array) return Buffer.from(data).toString('utf-8');
  if (data instanceof ArrayBuffer) {
    return Buffer.from(new Uint8Array(data)).toString('utf-8');
  }
  if (data?.buffer instanceof ArrayBuffer) {
    return Buffer.from(new Uint8Array(data.buffer)).toString('utf-8');
  }
  return data != null
    ? Buffer.from(Uint8Array.from(Object.values(data) as number[])).toString(
        'utf-8',
      )
    : '';
}
const FONTS_DIR = () => path.join(process.cwd(), 'fonts');

@Injectable()
export class ReportPdfService {
  private readonly logger = new Logger(ReportPdfService.name);
  private stimulsoft: any = null;

  private getStimulsoft(): any {
    if (this.stimulsoft) return this.stimulsoft;

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Stimulsoft = require('stimulsoft-reports-js');

    const fonts: Array<[string, string]> = [
      ['tahoma.ttf', 'Tahoma'],
      ['tahomabd.ttf', 'Tahoma'],
    ];

    for (const [file, family] of fonts) {
      const fontPath = path.join(FONTS_DIR(), file);
      if (!existsSync(fontPath)) {
        this.logger.warn(
          `Font tidak ditemukan: ${fontPath} — laporan tetap dirender dengan font fallback`,
        );
        continue;
      }
      Stimulsoft.Base.StiFontCollection.addOpentypeFontFile(fontPath, family);
    }

    Stimulsoft.Base.StiLicense.Key = STIMULSOFT_LICENSE_KEY;

    this.stimulsoft = Stimulsoft;
    return Stimulsoft;
  }

  /**
   * Nama template yang aman dipakai sebagai nama file + path lengkapnya.
   * `mrtName` datang dari body request, jadi path traversal ditolak di sini.
   */
  resolveTemplate(mrtName: string): { safeName: string; templatePath: string } {
    if (!mrtName || !mrtName.trim()) {
      throw new HttpException(
        'Field "mrtName" wajib diisi.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const safeName = path.basename(mrtName);
    if (safeName !== mrtName || !safeName.toLowerCase().endsWith('.mrt')) {
      throw new HttpException(
        `Nama template tidak valid: "${mrtName}".`,
        HttpStatus.BAD_REQUEST,
      );
    }

    return { safeName, templatePath: path.join(REPORTS_DIR(), safeName) };
  }

  /** Apakah template-nya memang ada di folder `reports`? */
  templateExists(mrtName: string): boolean {
    try {
      return existsSync(this.resolveTemplate(mrtName).templatePath);
    } catch {
      return false;
    }
  }

  /**
   * Muat template + data lalu render. Report hasilnya bisa diekspor berkali-
   * kali ke format berbeda tanpa render ulang — itu yang dipakai text mode,
   * yang butuh PDF (pratinjau) dan Text (byte ESC/P) dari SATU render.
   */
  private async renderReport(
    tables: Record<string, any[]>,
    mrtName: string,
    jalur: string,
  ): Promise<any> {
    const { safeName, templatePath } = this.resolveTemplate(mrtName);
    if (!existsSync(templatePath)) {
      throw new HttpException(
        `Template laporan tidak ditemukan: ${safeName}. Letakkan file .mrt di folder "reports".`,
        HttpStatus.NOT_FOUND,
      );
    }

    const Stimulsoft = this.getStimulsoft();

    const report = new Stimulsoft.Report.StiReport();
    report.loadFile(templatePath);

    const dataSet = new Stimulsoft.System.Data.DataSet('Data');
    dataSet.readJson(JSON.stringify(tables));

    report.dictionary.dataSources.clear();
    report.regData('Data', '', dataSet);
    report.dictionary.synchronize();

    const ringkasan = Object.entries(tables)
      .map(([nama, baris]) => `${nama}=${baris?.length ?? 0}`)
      .join(', ');
    this.logger.log(
      `[${jalur}] render → template=${safeName}, tables: ${ringkasan}`,
    );

    return new Promise<any>((resolve, reject) => {
      try {
        report.renderAsync(() => resolve(report));
      } catch (err) {
        reject(err);
      }
    });
  }

  async generatePdf(
    data: any[] | Record<string, any[]>,
    mrtName: string,
    tableName = 'data',
  ): Promise<Buffer> {
    const tables = Array.isArray(data) ? { [tableName]: data } : data;
    const report = await this.renderReport(tables, mrtName, 'generatePdf');
    return this.exportPdf(report);
  }

  /**
   * Render template TEXT jadi byte ESC/P siap cetak, plus setelan yang dipakai.
   *
   * Tidak ada PDF di sini: viewer menampilkan text mode sebagai GRID KARAKTER
   * yang digambar dari byte ini juga (lihat TextModePreview di frontend), jadi
   * yang dilihat user memang yang keluar di kertas — bukan render kedua yang
   * bisa berbeda. Itu juga menghemat satu render Stimulsoft per laporan.
   */
  async generateTextMode(
    data: any[] | Record<string, any[]>,
    mrtName: string,
    options: TextModeOptions = {},
    tableName = 'data',
  ): Promise<{
    text: Buffer;
    paper: TextPaperSize | null;
    setelan: Required<TextModeOptions>;
  }> {
    const tables = Array.isArray(data) ? { [tableName]: data } : data;
    const report = await this.renderReport(tables, mrtName, 'generateTextMode');
    const setelan = { ...TEXT_MODE_DEFAULTS, ...options };

    return {
      text: await this.exportTextMode(report, setelan),
      paper: this.paperSize(report),
      setelan,
    };
  }

  /**
   * Ukuran halaman template dalam mm.
   *
   * Dikirim ke Print Agent bersama byte cetak: printer dot-matrix memakainya
   * sebagai panjang halaman & margin kanan, printer laser/inkjet mengabaikan
   * ESC/P dan menggambar ulang teksnya di kertas seukuran ini. Tanpa nilai
   * ini agent memakai kertas bawaan printer (A4), dan cetakan di form
   * pra-cetak jadi meleset.
   */
  private paperSize(report: any): TextPaperSize | null {
    try {
      const halaman =
        report?.pages?.getByIndex?.(0) ?? report?.pages?.list?.[0] ?? null;
      const unit = halaman?.unit;
      if (!halaman || !unit?.convertToHInches) return null;

      // satuan report -> 1/100 inch -> mm, dibulatkan 0,1 mm.
      const keMm = (v: number) =>
        Math.round(unit.convertToHInches(v) * 2.54) / 10;
      const widthMm = keMm(halaman.pageWidth);
      const heightMm = keMm(halaman.pageHeight);

      return widthMm > 0 && heightMm > 0 ? { widthMm, heightMm } : null;
    } catch {
      return null;
    }
  }

  /**
   * Report yang SUDAH dirender -> byte ESC/P siap kirim ke printer.
   *
   * Urutannya sama persis dengan jalur browser (buildReportTextUrls di
   * frontend): export Text dengan killSpaceLines dimatikan dan zoomX mengikuti
   * CPI, lalu convertReportText, lalu preamble page length + pemilih pitch.
   */
  private async exportTextMode(
    report: any,
    options: TextModeOptions,
  ): Promise<Buffer> {
    const { linesPerPage, tableBodyRows, cpi, useZoomX, preserveTableBlanks } = {
      ...TEXT_MODE_DEFAULTS,
      ...options,
    };
    const Stimulsoft = this.getStimulsoft();
    const converter = getConverter();

    const settings = new Stimulsoft.Report.Export.StiTxtExportSettings();
    // Bawaan Stimulsoft membuang baris yang isinya cuma spasi, dan itu
    // menghapus ruang kosong yang memang disediakan di template — Total /
    // Terbilang / TTD jadi naik dan meleset dari form pra-cetak.
    settings.killSpaceLines = false;
    settings.killSpaceGraphLines = false;
    if (useZoomX) settings.zoomX = converter.cpiToZoomX(cpi);

    const raw = await new Promise<string>((resolve, reject) => {
      try {
        report.exportDocumentAsync(
          (txtData: any) => resolve(decodeExportedText(txtData)),
          Stimulsoft.Report.StiExportFormat.Text,
          null,
          settings,
        );
      } catch (err) {
        reject(err);
      }
    });

    const text = converter.convertReportText(raw, {
      preserveTableBlanks,
      tableBodyRows,
      styleMarkers: 'convert',
    });
    const isi = converter.interleaveCpiPages([{ cpi, text }], {
      escapeCodes: true,
      linesPerPage,
    });

    // SATU KARAKTER = SATU BYTE. Bukan Buffer.from(isi, 'utf8'): karakter di
    // atas 0x7F akan jadi dua byte atau lebih dan menggeser seluruh kolom
    // sesudahnya. Di kertas pra-cetak, kolom yang meleset = laporan tidak
    // terbaca. Karakter di atas 0xFF diganti '?' supaya tetap satu byte dan
    // kelihatan kalau converter meloloskan sesuatu.
    const bytes = Buffer.allocUnsafe(isi.length);
    for (let i = 0; i < isi.length; i++) {
      const kode = isi.charCodeAt(i);
      bytes[i] = kode > 0xff ? 0x3f : kode;
    }
    return bytes;
  }

  /** Report yang SUDAH dirender -> Buffer PDF. */
  private exportPdf(report: any): Promise<Buffer> {
    const Stimulsoft = this.getStimulsoft();
    return new Promise<Buffer>((resolve, reject) => {
      try {
        report.exportDocumentAsync((pdfData: Uint8Array) => {
          resolve(Buffer.from(pdfData));
        }, Stimulsoft.Report.StiExportFormat.Pdf);
      } catch (err) {
        reject(err);
      }
    });
  }
}
