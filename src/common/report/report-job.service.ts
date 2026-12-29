import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { requestContext } from '../context/request-context';
import {
  buildDoneExtras,
  type ReportJob,
  ReportJobStore,
} from './report-job.store';
import { ReportGateway } from './report.gateway';
import { ReportPdfService, type TextModeOptions } from './report-pdf.service';

export interface StartReportJobOptions {
  mrtName: string;
  loadData: () => Promise<any[] | Record<string, any[]>>;
  tableName?: string;
  filename?: string;
  /**
   * Setelan cetak text-mode, hanya kalau modulnya memang beda dari
   * TEXT_MODE_DEFAULTS. Template TEXT-nya sendiri TIDAK disebut di sini —
   * diturunkan dari `mrtName` lewat textMrtNameFor.
   */
  textModeOptions?: TextModeOptions;
}

/**
 * Nama template text-mode menurut konvensi: akhiran GRAFIS ditukar TEXT, dan
 * template tanpa akhiran itu cukup ditambahi TEXT sebelum ekstensinya.
 *
 *   LaporanKasGantung.mrt       -> LaporanKasGantungTEXT.mrt
 *   LaporanHutangGRAFIS.mrt     -> LaporanHutangTEXT.mrt
 *
 * Inti dari "tinggal pakai": modul tidak mendaftarkan apa pun. Begitu file
 * TEXT-nya ditaruh di folder `reports`, text mode hidup dengan sendirinya.
 */
/**
 * Designer template hanya tersedia di luar production. Dipakai memutuskan
 * apakah dataset job ikut disimpan — di production tidak ada yang menyimpan
 * data bisnis di memori hanya untuk alat developer.
 */
export const DESIGNER_ENABLED = process.env.NODE_ENV !== 'production';

export function textMrtNameFor(graphicMrt: string): string {
  const base = graphicMrt.replace(/\.mrt$/i, '');
  if (/TEXT$/i.test(base)) return `${base}.mrt`;
  return `${base.replace(/GRAFIS$/i, '')}TEXT.mrt`;
}

@Injectable()
export class ReportJobService {
  private readonly logger = new Logger(ReportJobService.name);

  constructor(
    private readonly jobStore: ReportJobStore,
    private readonly gateway: ReportGateway,
    private readonly reportPdf: ReportPdfService,
  ) {}

  start(options: StartReportJobOptions): { jobId: string } {
    const jobId = randomUUID();
    const filename =
      options.filename ?? options.mrtName.replace(/\.mrt$/i, '.pdf');

    this.jobStore.set(jobId, {
      status: 'processing',
      kind: 'pdf',
      createdAt: new Date(),
    });

    requestContext.exit(() => {
      void this.run(jobId, options, filename);
    });

    return { jobId };
  }

  private startProgressTicker(
    jobId: string,
    step: string,
    startPercent: number,
    capPercent: number,
  ): ReturnType<typeof setInterval> {
    let current = startPercent;
    const ticker = setInterval(() => {
      const remaining = capPercent - current;
      const increment = Math.max(0.5, remaining * 0.08);
      current = Math.min(current + increment, capPercent);
      this.gateway.emitProgress(jobId, {
        step,
        percent: Math.round(current),
        status: 'processing',
      });
    }, 400);
    ticker.unref?.();
    return ticker;
  }

  /**
   * PDF grafis yang dirender saat pertama kali diminta. Promise-nya disimpan
   * supaya unduhan berulang tidak merender ulang; kalau gagal, permintaan
   * berikutnya boleh mencoba lagi.
   */
  private tundaPdf(
    tables: Record<string, any[]>,
    mrtName: string,
  ): () => Promise<Buffer> {
    let hasil: Promise<Buffer> | undefined;
    return () => {
      hasil ??= this.reportPdf.generatePdf(tables, mrtName).catch((err) => {
        hasil = undefined;
        throw err;
      });
      return hasil;
    };
  }

  private failJob(jobId: string, step: string, error: string): void {
    this.jobStore.set(jobId, {
      status: 'error',
      kind: 'pdf',
      error,
      createdAt: new Date(),
    });
    this.gateway.emitProgress(jobId, {
      step,
      percent: 100,
      status: 'error',
      error,
    });
  }

  private async run(
    jobId: string,
    options: StartReportJobOptions,
    filename: string,
  ): Promise<void> {
    const startedAt = Date.now();

    // ── Tahap 1: ambil data ────────────────────────────────────────────────
    this.gateway.emitProgress(jobId, {
      step: 'Mengambil data dari database...',
      percent: 5,
      status: 'processing',
    });

    const queryTicker = this.startProgressTicker(
      jobId,
      'Mengambil data dari database...',
      5,
      35,
    );

    let tables: Record<string, any[]>;
    let mainRows: any[];
    try {
      const loaded = await options.loadData();
      tables = Array.isArray(loaded)
        ? { [options.tableName ?? 'data']: loaded }
        : loaded;
      mainRows = Object.values(tables)[0] ?? [];
      clearInterval(queryTicker);

      const ringkasan = Object.entries(tables)
        .map(([nama, baris]) => `${nama}=${baris?.length ?? 0}`)
        .join(', ');
      this.logger.log(
        `[run] query done → jobId=${jobId}, ${ringkasan}, duration=${
          Date.now() - startedAt
        }ms`,
      );
    } catch (err: any) {
      clearInterval(queryTicker);
      this.logger.error(
        `[run] query FAILED → jobId=${jobId}, error=${err.message}`,
        err.stack,
      );
      this.failJob(
        jobId,
        'Gagal mengambil data dari database.',
        err.message ?? 'Unknown error',
      );
      return;
    }

    if (mainRows.length === 0) {
      this.logger.warn(`[run] tidak ada data → jobId=${jobId}`);
      this.failJob(
        jobId,
        'Data tidak tersedia.',
        'Tidak ada data yang cocok dengan filter yang dipilih.',
      );
      return;
    }

    // ── Tahap 2: render text mode, atau PDF kalau tidak ada text mode ──────
    this.gateway.emitProgress(jobId, {
      step: 'Data diterima, memuat template laporan...',
      percent: 40,
      status: 'processing',
    });

    const pdfTicker = this.startProgressTicker(
      jobId,
      'Merender laporan...',
      40,
      93,
    );

    try {
      // Text mode: kalau template <nama>TEXT.mrt ada, cukup itu yang dirender.
      // Tab Text yang pertama tampil, jadi PDF grafisnya ditunda sampai tab
      // Grafis dibuka. Kegagalannya TIDAK membatalkan laporan — PDF grafisnya
      // langsung dirender, cuma tab Text Mode yang tidak muncul.
      const textMrt = textMrtNameFor(options.mrtName);
      let artifacts: ReportJob['artifacts'];
      let paper: { widthMm: number; heightMm: number } | null = null;
      let setelanText: { linesPerPage: number; cpi: number } | null = null;

      if (this.reportPdf.templateExists(textMrt)) {
        try {
          const hasil = await this.reportPdf.generateTextMode(
            tables,
            textMrt,
            options.textModeOptions,
          );
          paper = hasil.paper;
          setelanText = {
            linesPerPage: hasil.setelan.linesPerPage,
            cpi: hasil.setelan.cpi,
          };
          const dasar = filename.replace(/\.pdf$/i, '');
          artifacts = {
            text: {
              buffer: hasil.text,
              filename: `${dasar}.txt`,
              mime: 'text/plain',
            },
          };
          this.logger.log(
            `[run] text mode siap → jobId=${jobId}, template=${textMrt}, ` +
              `txt=${hasil.text.length} bytes`,
          );
        } catch (err: any) {
          this.logger.error(
            `[run] text mode GAGAL → jobId=${jobId}, template=${textMrt}, error=${err.message}`,
            err.stack,
          );
          artifacts = undefined;
        }
      }

      // `tables` sudah berbentuk objek bernama di atas, jadi tableName
      // tidak perlu diteruskan lagi.
      const pdfBuffer = artifacts
        ? undefined
        : await this.reportPdf.generatePdf(tables, options.mrtName);

      const job: ReportJob = {
        status: 'done',
        kind: 'pdf',
        buffer: pdfBuffer,
        renderPdf: artifacts
          ? this.tundaPdf(tables, options.mrtName)
          : undefined,
        filename,
        createdAt: new Date(),
        artifacts,
        textMode:
          artifacts && setelanText ? { paper, ...setelanText } : undefined,
        // Dipakai tombol Designer di viewer: designer memakai template dan
        // data yang PERSIS dirender job ini, bukan hasil fetch ulang yang
        // bisa berbeda.
        designer: DESIGNER_ENABLED
          ? { mrtName: options.mrtName, tables }
          : undefined,
      };
      this.jobStore.set(jobId, job);

      this.logger.log(
        `[run] DONE → jobId=${jobId}, pdf=${
          pdfBuffer ? `${pdfBuffer.length} bytes` : 'ditunda'
        }, totalDuration=${Date.now() - startedAt}ms`,
      );

      this.gateway.emitProgress(jobId, {
        step: 'PDF siap diunduh.',
        percent: 100,
        status: 'done',
        downloadUrl: `/report/download/${jobId}`,
        // Field text mode dirakit dari job yang baru disimpan, lewat fungsi
        // yang sama dengan emit susulan di gateway — supaya client yang telat
        // join tidak pernah dapat payload yang lebih miskin.
        ...buildDoneExtras(jobId, job),
      });
    } catch (err: any) {
      this.logger.error(
        `[run] generatePdf FAILED → jobId=${jobId}, error=${err.message}`,
        err.stack,
      );
      this.failJob(
        jobId,
        'Gagal generate PDF.',
        err?.response?.message ?? err.message ?? 'Unknown error',
      );
    } finally {
      clearInterval(pdfTicker);
    }
  }
}
