import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  InternalServerErrorException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import { Request } from 'express';
import { z } from 'zod';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { ExportJobService } from 'src/common/report/export-job.service';
import { ReportJobService } from 'src/common/report/report-job.service';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from 'src/modules/auth/auth.guard';
import {
  CreatePengembaliankasgantungheaderDto,
  CreatePengembaliankasgantungheaderSchema,
} from './dto/create-pengembaliankasgantungheader.dto';
import {
  ExportPengembaliankasgantungheaderDto,
  ExportPengembaliankasgantungheaderSchema,
} from './dto/export-pengembaliankasgantungheader.dto';
import {
  ReportPengembaliankasgantungheaderDto,
  ReportPengembaliankasgantungheaderSchema,
} from './dto/report-pengembaliankasgantungheader.dto';
import {
  UpdatePengembaliankasgantungheaderDto,
  UpdatePengembaliankasgantungheaderSchema,
} from './dto/update-pengembaliankasgantungheader.dto';
import {
  CheckValidasiResult,
  PengembalianKasGantungHeaderListResult,
  PengembaliankasgantungheaderService,
} from './pengembaliankasgantungheader.service';

type AuthRequest = Request & { user?: { user?: { username?: string } } };
type JobResult = { jobId: string };

const DEFAULT_SORT_BY = 'nobukti';

const CheckValidasiSchema = z.object({
  aksi: z.enum(['EDIT', 'DELETE'], { message: 'aksi harus EDIT atau DELETE' }),
  value: z.union([z.string(), z.number()]).transform(String),
});
type CheckValidasiDto = z.input<typeof CheckValidasiSchema>;

function usernameOf(req: AuthRequest): string {
  return req.user?.user?.username || 'unknown';
}

function fileStamp(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

/**
 * Setiap route WAJIB diikuti `//@PENGEMBALIAN-KAS-GANTUNG`: regex ACO memakai
 * pencocokan lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag
 * ini = acos.class; huruf kecilnya = slug halaman frontend
 * (`/dashboard/pengembalian-kas-gantung`).
 *
 * Catch tidak membungkus HttpException: 400/404/409 dari service sampai ke
 * frontend apa adanya (bukan 500).
 */
@Controller('pengembaliankasgantungheader')
export class PengembaliankasgantungheaderController {
  constructor(
    private readonly pengembaliankasgantungheaderService: PengembaliankasgantungheaderService,
    private readonly reportJobService: ReportJobService,
    private readonly exportJobService: ExportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@PENGEMBALIAN-KAS-GANTUNG
  async create(
    @Body(new ZodValidationPipe(CreatePengembaliankasgantungheaderSchema))
    data: CreatePengembaliankasgantungheaderDto,
    @Req() req: AuthRequest,
  ): ReturnType<PengembaliankasgantungheaderService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.pengembaliankasgantungheaderService.create(
        data,
        trx,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA PENGEMBALIAN KAS GANTUNG.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@PENGEMBALIAN-KAS-GANTUNG
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  findAll(
    @Query() query: FindAllDto,
  ): Promise<PengembalianKasGantungHeaderListResult> {
    const { search, page, limit, sortBy, sortDirection, isLookUp, ...filters } =
      query;

    const params: FindAllParams = {
      search,
      // filters membawa tglDari/tglSampai/bank_id (FilterGrid) + filter kolom
      // grid. Key lain (mis. isreload dari frontend lama) diabaikan service.
      filters,
      // Query string selalu string (pipe tidak mentransformasi).
      pagination: { page: Number(page) || 1, limit: Number(limit) || 0 },
      sort: {
        sortBy: sortBy || DEFAULT_SORT_BY,
        sortDirection: sortDirection || 'asc',
      },
      isLookUp: isLookUp === 'true',
    };
    // Tanpa transaksi: transaksi menahan satu koneksi pool selama request.
    return this.pengembaliankasgantungheaderService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Post('check-validation')
  //@PENGEMBALIAN-KAS-GANTUNG
  async checkValidasi(
    @Body(new ZodValidationPipe(CheckValidasiSchema)) body: CheckValidasiDto,
    @Req() req: AuthRequest,
  ): Promise<CheckValidasiResult> {
    const trx = await dbMssql.transaction();
    try {
      const result =
        await this.pengembaliankasgantungheaderService.checkValidasi(
          body.aksi,
          String(body.value),
          usernameOf(req),
          trx,
        );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MEMERIKSA DATA PENGEMBALIAN KAS GANTUNG.',
      );
    }
  }

  /**
   * Cetak bukti (LaporanPengembalianKasGantung.mrt, satu transaksi) di
   * background; PDF di GET /report/download/:jobId.
   */
  @UseGuards(AuthGuard)
  @Post('report')
  //@PENGEMBALIAN-KAS-GANTUNG
  report(
    @Body(new ZodValidationPipe(ReportPengembaliankasgantungheaderSchema))
    body: ReportPengembaliankasgantungheaderDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, id, judullaporan } = body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.pengembaliankasgantungheaderService.loadReportData(
          String(id).trim(),
          { username, judullaporan },
          dbMssql,
        ),
    });
  }

  /**
   * Export Excel SATU bukti beserta rinciannya (cakupan sama dengan cetak
   * bukti) di background; file di GET /report/download/:jobId. Header dibaca
   * sebelum job dimulai supaya id yang tidak ada langsung 404.
   */
  @UseGuards(AuthGuard)
  @Post('export')
  //@PENGEMBALIAN-KAS-GANTUNG
  async exportBackground(
    @Body(new ZodValidationPipe(ExportPengembaliankasgantungheaderSchema))
    body: ExportPengembaliankasgantungheaderDto,
  ): Promise<JobResult> {
    const header =
      await this.pengembaliankasgantungheaderService.loadExportBuktiHeader(
        String(body.id).trim(),
        dbMssql,
      );
    const nobukti = String(header.nobukti ?? '');
    const safeNobukti = nobukti.replace(/[^A-Za-z0-9_-]+/g, '');

    return this.exportJobService.start({
      filename: `pengembalian_kas_gantung_${safeNobukti}_${fileStamp()}.xlsx`,
      countRows: () =>
        this.pengembaliankasgantungheaderService.countExportBuktiRows(
          nobukti,
          dbMssql,
        ),
      streamRows: () =>
        this.pengembaliankasgantungheaderService
          .buildExportBuktiQuery(nobukti, dbMssql)
          .stream(),
      sheet:
        this.pengembaliankasgantungheaderService.buildExportBuktiSheet(header),
    });
  }

  @UseGuards(AuthGuard)
  @Get(':id')
  //@PENGEMBALIAN-KAS-GANTUNG
  findOne(
    @Param('id') id: string,
  ): ReturnType<PengembaliankasgantungheaderService['findOne']> {
    return this.pengembaliankasgantungheaderService.findOne(id, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put(':id')
  //@PENGEMBALIAN-KAS-GANTUNG
  async update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdatePengembaliankasgantungheaderSchema))
    data: UpdatePengembaliankasgantungheaderDto,
    @Req() req: AuthRequest,
  ): ReturnType<PengembaliankasgantungheaderService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.pengembaliankasgantungheaderService.update(
        id,
        data,
        trx,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGUBAH DATA PENGEMBALIAN KAS GANTUNG.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@PENGEMBALIAN-KAS-GANTUNG
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<PengembaliankasgantungheaderService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.pengembaliankasgantungheaderService.delete(
        id,
        trx,
        usernameOf(req),
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGHAPUS DATA PENGEMBALIAN KAS GANTUNG.',
      );
    }
  }
}
