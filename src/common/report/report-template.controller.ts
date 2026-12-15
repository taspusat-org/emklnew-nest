import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import * as path from 'path';
import { AuthGuard } from '../../modules/auth/auth.guard';
import {
  MRT_CONVERTER_VERSION,
  ReportPdfService,
  TEXT_MODE_DEFAULTS,
} from './report-pdf.service';

/**
 * Baca & simpan template .mrt untuk designer di frontend.
 *
 * Template tinggal di backend (folder `reports`), jadi designer tidak bisa lagi
 * mengambilnya dari `public/reports` milik frontend.
 *
 * MENYIMPAN DIMATIKAN DI PRODUKSI. Menulis file template di server lewat HTTP
 * adalah permukaan serang yang tidak sebanding dengan manfaatnya: mendesain
 * template itu pekerjaan developer, dan hasilnya ikut rilis seperti kode lain.
 */
@Controller('report/template')
export class ReportTemplateController {
  private readonly logger = new Logger(ReportTemplateController.name);

  /** Template terbesar di repo ini ~65 KB; 5 MB sudah sangat longgar. */
  private readonly MAX_BYTES = 5 * 1024 * 1024;

  /**
   * Draft designer. Autosave Stimulsoft mendarat di sini, BUKAN di folder
   * `reports` — template yang dipakai mencetak hanya berubah kalau user
   * menyimpan sendiri (Ctrl+S / tombol Save).
   *
   * Di bawah `tmp` yang memang sudah di-gitignore, jadi draft tidak pernah
   * ikut masuk repo.
   */
  private draftPath(safeName: string): string {
    return path.join(process.cwd(), 'tmp', 'designer-drafts', safeName);
  }

  constructor(private readonly reportPdf: ReportPdfService) {}

  /**
   * Isi template + setelan yang dipakai saat mencetaknya, supaya pratinjau di
   * designer memakai angka yang sama dengan hasil cetak sungguhan.
   *
   * `exists: false` bukan error: designer memang dipakai untuk MEMBUAT
   * template TEXT yang belum ada, dengan template grafis sebagai titik awal.
   */
  @UseGuards(AuthGuard)
  @Get(':name')
  read(@Param('name') name: string) {
    const { safeName, templatePath } = this.reportPdf.resolveTemplate(name);

    if (!existsSync(templatePath)) {
      return {
        name: safeName,
        exists: false,
        content: null,
        draft: this.readDraft(safeName),
        textModeDefaults: TEXT_MODE_DEFAULTS,
        converterVersion: MRT_CONVERTER_VERSION,
      };
    }

    return {
      name: safeName,
      exists: true,
      content: readFileSync(templatePath, 'utf-8'),
      draft: this.readDraft(safeName),
      textModeDefaults: TEXT_MODE_DEFAULTS,
      converterVersion: MRT_CONVERTER_VERSION,
    };
  }

  /** Draft yang belum disimpan ke folder `reports`, kalau ada. */
  private readDraft(
    safeName: string,
  ): { content: string; savedAt: string } | null {
    const draft = this.draftPath(safeName);
    if (!existsSync(draft)) return null;

    return {
      content: readFileSync(draft, 'utf-8'),
      savedAt: statSync(draft).mtime.toISOString(),
    };
  }

  /**
   * `draft: true` -> simpan ke folder sementara saja. Dipakai autosave
   * Stimulsoft, yang menembak sendiri tiap beberapa menit; tanpa pemisahan ini
   * template yang dipakai mencetak ikut berubah walau user belum menyimpan.
   */
  @UseGuards(AuthGuard)
  @Post(':name')
  save(
    @Param('name') name: string,
    @Body() body: { content?: string; draft?: boolean },
  ) {
    if (process.env.NODE_ENV === 'production') {
      throw new HttpException(
        'Menyimpan template dimatikan di production. Desain template di ' +
          'lingkungan dev, lalu ikutkan file .mrt-nya pada rilis.',
        HttpStatus.FORBIDDEN,
      );
    }

    const { safeName, templatePath } = this.reportPdf.resolveTemplate(name);
    const content = body?.content;

    if (typeof content !== 'string' || content.length === 0) {
      throw new HttpException(
        'Field "content" wajib diisi.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (Buffer.byteLength(content, 'utf-8') > this.MAX_BYTES) {
      throw new HttpException(
        'Isi template melebihi batas 5 MB.',
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    if (body?.draft) {
      const draft = this.draftPath(safeName);
      mkdirSync(path.dirname(draft), { recursive: true });
      writeFileSync(draft, content, 'utf-8');

      this.logger.log(`[save] draft ${safeName} tersimpan (belum dipakai cetak)`);
      return { name: safeName, draft: true, message: 'Draft tersimpan' };
    }

    // Versi sebelumnya disimpan sekali: mendesain text-mode itu coba-coba, dan
    // kehilangan template yang tadi sudah benar itu mahal.
    if (existsSync(templatePath)) {
      copyFileSync(templatePath, `${templatePath}.bak`);
    }
    writeFileSync(templatePath, content, 'utf-8');

    // Draft sudah naik jadi template sungguhan, jadi tidak perlu ditawarkan
    // lagi saat designer dibuka berikutnya.
    rmSync(this.draftPath(safeName), { force: true });

    this.logger.log(`[save] template ${safeName} tersimpan`);
    return { name: safeName, draft: false, message: 'Template tersimpan' };
  }
}
