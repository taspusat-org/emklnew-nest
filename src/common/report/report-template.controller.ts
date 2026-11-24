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
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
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
        textModeDefaults: TEXT_MODE_DEFAULTS,
        converterVersion: MRT_CONVERTER_VERSION,
      };
    }

    return {
      name: safeName,
      exists: true,
      content: readFileSync(templatePath, 'utf-8'),
      textModeDefaults: TEXT_MODE_DEFAULTS,
      converterVersion: MRT_CONVERTER_VERSION,
    };
  }

  @UseGuards(AuthGuard)
  @Post(':name')
  save(@Param('name') name: string, @Body() body: { content?: string }) {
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

    // Versi sebelumnya disimpan sekali: mendesain text-mode itu coba-coba, dan
    // kehilangan template yang tadi sudah benar itu mahal.
    if (existsSync(templatePath)) {
      copyFileSync(templatePath, `${templatePath}.bak`);
    }
    writeFileSync(templatePath, content, 'utf-8');

    this.logger.log(`[save] template ${safeName} tersimpan`);
    return { name: safeName, message: 'Template tersimpan' };
  }
}
