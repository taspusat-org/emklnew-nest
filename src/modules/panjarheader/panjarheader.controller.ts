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
  CreatePanjarHeaderDto,
  CreatePanjarHeaderSchema,
} from './dto/create-panjarheader.dto';
import {
  ExportPanjarheaderDto,
  ExportPanjarheaderSchema,
} from './dto/export-panjarheader.dto';
import {
  ReportPanjarheaderDto,
  ReportPanjarheaderSchema,
} from './dto/report-panjarheader.dto';
import {
  UpdatePanjarHeaderDto,
  UpdatePanjarHeaderSchema,
} from './dto/update-panjarheader.dto';
import {
  CheckValidasiResult,
  PanjarHeaderListResult,
  PanjarheaderService,
} from './panjarheader.service';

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
 * Setiap route WAJIB diikuti `//@PANJAR-HEADER`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag ini =
 * acos.class; huruf kecilnya = slug halaman frontend (`/dashboard/panjar-header`).
 *
 * Catch tidak membungkus HttpException: 400/404/409 dari service sampai ke
 * frontend apa adanya (bukan 500).
 */
@Controller('panjarheader')
export class PanjarheaderController {
  constructor(
    private readonly panjarheaderService: PanjarheaderService,
    private readonly reportJobService: ReportJobService,
    private readonly exportJobService: ExportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@PANJAR-HEADER
  async create(
    @Body(new ZodValidationPipe(CreatePanjarHeaderSchema))
    data: CreatePanjarHeaderDto,
    @Req() req: AuthRequest,
  ): ReturnType<PanjarheaderService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.panjarheaderService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENYIMPAN DATA PANJAR.');
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@PANJAR-HEADER
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  findAll(@Query() query: FindAllDto): Promise<PanjarHeaderListResult> {
    const { search, page, limit, sortBy, sortDirection, isLookUp, ...filters } =
      query;

    const params: FindAllParams = {
      search,
      // filters membawa tglDari/tglSampai (periode) + filter kolom grid.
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
    return this.panjarheaderService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Post('check-validation')
  //@PANJAR-HEADER
  async checkValidasi(
    @Body(new ZodValidationPipe(CheckValidasiSchema)) body: CheckValidasiDto,
    @Req() req: AuthRequest,
  ): Promise<CheckValidasiResult> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.panjarheaderService.checkValidasi(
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
      throw new InternalServerErrorException('GAGAL MEMERIKSA DATA PANJAR.');
    }
  }

  /** Cetak PanjarHeader.mrt (satu bukti) di background; PDF di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@PANJAR-HEADER
  report(
    @Body(new ZodValidationPipe(ReportPanjarheaderSchema))
    body: ReportPanjarheaderDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, id, judullaporan } = body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.panjarheaderService.loadReportData(
          String(id).trim(),
          { username, judullaporan },
          dbMssql,
        ),
    });
  }

  @UseGuards(AuthGuard)
  @Post('export')
  //@PANJAR-HEADER
  exportBackground(
    @Body(new ZodValidationPipe(ExportPanjarheaderSchema))
    body: ExportPanjarheaderDto,
  ): JobResult {
    const { search, filters, sortBy, sortDirection } = body;
    const queryParams = {
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || DEFAULT_SORT_BY,
        sortDirection: sortDirection || 'asc',
      },
    };

    return this.exportJobService.start({
      filename: `laporan_panjar_${fileStamp()}.xlsx`,
      countRows: () =>
        this.panjarheaderService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.panjarheaderService
          .buildExportQuery(queryParams, dbMssql)
          .stream(),
      sheet: this.panjarheaderService.exportSheet,
    });
  }

  @UseGuards(AuthGuard)
  @Get(':id')
  //@PANJAR-HEADER
  findOne(@Param('id') id: string): ReturnType<PanjarheaderService['findOne']> {
    return this.panjarheaderService.findOne(id, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put(':id')
  //@PANJAR-HEADER
  async update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdatePanjarHeaderSchema))
    data: UpdatePanjarHeaderDto,
    @Req() req: AuthRequest,
  ): ReturnType<PanjarheaderService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.panjarheaderService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENGUBAH DATA PANJAR.');
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@PANJAR-HEADER
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<PanjarheaderService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.panjarheaderService.delete(
        id,
        trx,
        usernameOf(req),
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENGHAPUS DATA PANJAR.');
    }
  }
}
