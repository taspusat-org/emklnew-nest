import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'fs';
import {
  REPORT_JOB_MIME,
  type ReportArtifactName,
  ReportJobStore,
} from './report-job.store';
import { DESIGNER_ENABLED, textMrtNameFor } from './report-job.service';
import { AuthGuard } from '../../modules/auth/auth.guard';
import { SetRequestTimeout } from '../decorators/set-timeout.decorator';

/** PDF job text mode dirender DI DALAM request unduhan, jadi batasnya longgar. */
const BATAS_UNDUH_MS = 5 * 60 * 1000;

/**
 * Job masih dibutuhkan sesudah PDF utamanya diunduh?
 *
 * Tanpa ini job langsung dihapus begitu PDF-nya terkirim, dan tombol Designer
 * di viewer selalu gagal untuk modul yang BELUM punya template TEXT — padahal
 * justru itu kasus utama designer dipakai.
 */
function masihDipakai(job: { artifacts?: unknown; designer?: unknown }): boolean {
  return Boolean(job.artifacts || job.designer);
}

@Controller('report')
export class ReportController {
  private readonly logger = new Logger(ReportController.name);

  constructor(private readonly jobStore: ReportJobStore) {}

  /**
   * Template + data yang dipakai job ini, untuk membuka designer dari viewer.
   *
   * Dibatasi non-production: isinya data bisnis mentah, dan designer memang
   * alat developer. Di production job-nya pun tidak menyimpannya.
   */
  @UseGuards(AuthGuard)
  @Get('job/:jobId/data')
  designerData(@Param('jobId') jobId: string) {
    if (!DESIGNER_ENABLED) {
      throw new HttpException(
        'Designer template tidak tersedia di production.',
        HttpStatus.FORBIDDEN,
      );
    }

    const job = this.jobStore.get(jobId);
    if (!job?.designer) {
      throw new HttpException(
        'Data laporan sudah tidak tersedia. Cetak ulang laporannya, lalu buka designer dari viewer.',
        HttpStatus.NOT_FOUND,
      );
    }

    return {
      mrtName: job.designer.mrtName,
      textMrtName: textMrtNameFor(job.designer.mrtName),
      tables: job.designer.tables,
    };
  }

  /**
   * `artifact` kosong = PDF utama (perilaku lama, dipakai semua modul).
   * 'text' hanya ada di job yang modulnya punya template TEXT; di job itu PDF
   * utamanya baru dirender di sini, saat pertama kali diunduh.
   */
  // Dua path eksplisit, bukan ':artifact?' — path-to-regexp v8 (dipakai
  // @nestjs/swagger di repo ini) menolak penanda opsional itu saat start.
  @SetRequestTimeout(BATAS_UNDUH_MS)
  @Get(['download/:jobId', 'download/:jobId/:artifact'])
  async download(
    @Param('jobId') jobId: string,
    @Param('artifact') artifact: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const job = this.jobStore.get(jobId);

    if (!job) {
      throw new HttpException(
        'Job tidak ditemukan atau sudah expired.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (job.status === 'processing') {
      throw new HttpException('Berkas masih diproses.', HttpStatus.ACCEPTED);
    }

    if (job.status === 'error') {
      throw new HttpException(
        job.error ?? 'Terjadi kesalahan saat membuat laporan.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // Berkas tambahan (text mode) disimpan di memori, tidak pernah sebagai
    // file, jadi jalurnya pendek dan job-nya TIDAK dihapus sesudah diunduh:
    // satu job melayani beberapa berkas, dan sisanya masih akan diambil.
    if (artifact) {
      const extra = job.artifacts?.[artifact as ReportArtifactName];
      if (!extra) {
        throw new HttpException(
          `Berkas "${artifact}" tidak tersedia untuk job ini.`,
          HttpStatus.NOT_FOUND,
        );
      }

      res
        .set({
          'Content-Type': extra.mime,
          'Content-Disposition': `attachment; filename="${extra.filename}"`,
          'Content-Length': extra.buffer.length,
        })
        .status(HttpStatus.OK)
        .send(extra.buffer);

      this.logger.log(
        `[download] job ${jobId} artifact ${artifact} terkirim (${extra.buffer.length} bytes)`,
      );
      return;
    }

    const headers: Record<string, string | number> = {
      // PDF (report) dan XLSX (export) memakai endpoint unduh yang sama, jadi
      // Content-Type diambil dari jenis job — bukan di-hardcode pdf.
      'Content-Type': REPORT_JOB_MIME[job.kind] ?? REPORT_JOB_MIME.pdf,
      'Content-Disposition': `attachment; filename="${job.filename}"`,
    };

    // Hasil besar disimpan sebagai file dan dikirim streaming supaya tidak
    // perlu memuat seluruh isinya ke memori hanya untuk mengirimnya.
    if (job.filePath) {
      if (!fs.existsSync(job.filePath)) {
        this.jobStore.delete(jobId);
        throw new HttpException(
          'Berkas hasil sudah tidak tersedia.',
          HttpStatus.NOT_FOUND,
        );
      }

      const { size } = fs.statSync(job.filePath);
      res.set({ ...headers, 'Content-Length': size });
      res.status(HttpStatus.OK);

      const stream = fs.createReadStream(job.filePath);
      stream.on('error', (err) => {
        this.logger.error(`[download] gagal membaca ${job.filePath}`, err);
        res.destroy(err);
      });
      // Hapus job + file setelah response selesai — kecuali job ini masih
      // dibutuhkan sesudahnya: berkas text mode yang belum diambil viewer,
      // atau data designer (mode dev) yang baru dipakai kalau user menekan
      // tombol Designer. Keduanya dibiarkan kedaluwarsa lewat TTL job store.
      if (!masihDipakai(job)) {
        res.on('close', () => this.jobStore.delete(jobId));
      }
      stream.pipe(res);

      this.logger.log(`[download] job ${jobId} dikirim streaming (${size} bytes)`);
      return;
    }

    const buffer = job.buffer ?? (await job.renderPdf!());
    res.set({ ...headers, 'Content-Length': buffer.length });
    res.status(HttpStatus.OK).send(buffer);

    this.logger.log(
      `[download] job ${jobId} terkirim (${buffer.length} bytes)`,
    );
    if (!masihDipakai(job)) this.jobStore.delete(jobId);
  }
}
