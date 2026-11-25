import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';

export type ReportJobKind = 'pdf' | 'excel';

export const REPORT_JOB_MIME: Record<ReportJobKind, string> = {
  pdf: 'application/pdf',
  excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/**
 * Berkas tambahan di job yang sama, diambil lewat
 * GET /report/download/:jobId/:artifact.
 *
 * Dipakai text mode: satu job menghasilkan PDF grafis (artifact bawaan),
 * PDF layout text-mode untuk pratinjau, dan .txt ESC/P untuk printer jarum.
 * Satu job supaya ketiganya dijamin berasal dari data yang sama dan user cuma
 * melihat satu progress bar.
 */
export type ReportArtifactName = 'text-pdf' | 'text';

export interface ReportArtifact {
  buffer: Buffer;
  filename: string;
  mime: string;
}

export interface ReportJob {
  status: 'processing' | 'done' | 'error';
  kind: ReportJobKind;
  buffer?: Buffer;
  filePath?: string;
  filename?: string;
  error?: string;
  createdAt: Date;
  /** Kosong untuk job biasa; terisi hanya kalau modulnya punya template TEXT. */
  artifacts?: Partial<Record<ReportArtifactName, ReportArtifact>>;
  /**
   * Template + data yang dipakai job ini, untuk membuka designer dari viewer.
   *
   * HANYA diisi di luar production (lihat ReportJobService): ini data bisnis
   * mentah yang menganggur di memori, dan designer memang alat developer.
   * Ikut terhapus bersama job-nya lewat TTL store.
   */
  designer?: {
    mrtName: string;
    tables: Record<string, any[]>;
  };
}

@Injectable()
export class ReportJobStore {
  private readonly logger = new Logger(ReportJobStore.name);
  private readonly store = new Map<string, ReportJob>();
  private readonly TTL_MS = 10 * 60 * 1000; // 10 menit

  set(jobId: string, job: ReportJob): void {
    this.store.set(jobId, job);

    // Auto-cleanup setelah TTL supaya hasil besar tidak menumpuk di memori
    // maupun di folder tmp.
    setTimeout(() => {
      this.delete(jobId);
    }, this.TTL_MS).unref?.();
  }

  get(jobId: string): ReportJob | undefined {
    return this.store.get(jobId);
  }

  delete(jobId: string): void {
    const job = this.store.get(jobId);
    this.store.delete(jobId);

    if (!job?.filePath) return;
    fs.promises.unlink(job.filePath).catch((err) => {
      // File mungkin sudah hilang (dihapus manual / tmp dibersihkan) — cukup
      // dicatat, bukan kondisi yang perlu menggagalkan apa pun.
      this.logger.debug(
        `[cleanup] gagal menghapus ${job.filePath}: ${err.message}`,
      );
    });
  }
}
