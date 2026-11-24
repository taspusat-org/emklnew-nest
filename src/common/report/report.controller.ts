import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'fs';
import {
  REPORT_JOB_MIME,
  type ReportArtifactName,
  ReportJobStore,
} from './report-job.store';

@Controller('report')
export class ReportController {
  private readonly logger = new Logger(ReportController.name);

  constructor(private readonly jobStore: ReportJobStore) {}

  /**
   * `artifact` kosong = PDF utama (perilaku lama, dipakai semua modul).
   * 'text-pdf' / 'text' hanya ada di job yang modulnya punya template TEXT.
   */
  @Get('download/:jobId/:artifact?')
  download(
    @Param('jobId') jobId: string,
    @Param('artifact') artifact: string | undefined,
    @Res() res: Response,
  ): void {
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
      // menyimpan berkas text mode yang belum diambil viewer. Yang itu
      // dibiarkan kedaluwarsa lewat TTL job store.
      if (!job.artifacts) {
        res.on('close', () => this.jobStore.delete(jobId));
      }
      stream.pipe(res);

      this.logger.log(`[download] job ${jobId} dikirim streaming (${size} bytes)`);
      return;
    }

    res.set({ ...headers, 'Content-Length': job.buffer!.length });
    res.status(HttpStatus.OK).send(job.buffer);

    this.logger.log(
      `[download] job ${jobId} terkirim (${job.buffer!.length} bytes)`,
    );
    if (!job.artifacts) this.jobStore.delete(jobId);
  }
}
