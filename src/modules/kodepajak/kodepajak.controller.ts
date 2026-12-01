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
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { KeyboardOnlyValidationPipe } from 'src/common/pipes/keyboardonly-validation.pipe';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { ExportJobService } from 'src/common/report/export-job.service';
import { ReportJobService } from 'src/common/report/report-job.service';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from '../auth/auth.guard';
import {
  CreateKodePajakDto,
  CreateKodePajakSchema,
} from './dto/create-kodepajak.dto';
import {
  ExportKodePajakDto,
  ExportKodePajakSchema,
} from './dto/export-kodepajak.dto';
import {
  ReportKodePajakDto,
  ReportKodePajakSchema,
} from './dto/report-kodepajak.dto';
import {
  UpdateKodePajakDto,
  UpdateKodePajakSchema,
} from './dto/update-kodepajak.dto';
import { KodePajakListResult, KodePajakService } from './kodepajak.service';

type AuthRequest = Request & { user?: { user?: { username?: string } } };
type JobResult = { jobId: string };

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
 * Setiap route WAJIB diikuti `//@KODEPAJAK`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag ini =
 * acos.class = slug halaman frontend (`/dashboard/kodepajak`).
 */
@Controller('kodepajak')
export class KodePajakController {
  constructor(
    private readonly kodePajakService: KodePajakService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@KODEPAJAK
  async create(
    @Body(
      new ZodValidationPipe(CreateKodePajakSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateKodePajakDto,
    @Req() req: AuthRequest,
  ): ReturnType<KodePajakService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.kodePajakService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA KODE PAJAK.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@KODEPAJAK
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto): Promise<KodePajakListResult> {
    const { search, page, limit, sortBy, sortDirection, isLookUp, ...filters } =
      query;

    const params: FindAllParams = {
      search,
      filters,
      pagination: {
        page: page || 1,
        limit: limit === 0 || !limit ? undefined : limit,
      },
      sort: {
        sortBy: sortBy || 'kode',
        sortDirection: sortDirection || 'asc',
      },
      isLookUp: isLookUp === 'true',
    };
    // Tanpa transaksi: transaksi menahan satu koneksi pool selama request.
    return this.kodePajakService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@KODEPAJAK
  async update(
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(UpdateKodePajakSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateKodePajakDto,
    @Req() req: AuthRequest,
  ): ReturnType<KodePajakService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.kodePajakService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENGUBAH DATA KODE PAJAK.');
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@KODEPAJAK
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<KodePajakService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.kodePajakService.delete(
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
        'GAGAL MENGHAPUS DATA KODE PAJAK.',
      );
    }
  }

  /** Cetak LaporanKodePajak.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@KODEPAJAK
  report(
    @Body(new ZodValidationPipe(ReportKodePajakSchema))
    body: ReportKodePajakDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.kodePajakService.loadReportData(
          {
            search,
            filters: (filters ?? {}) as Record<string, string | number>,
            sort: {
              sortBy: sortBy || 'kode',
              sortDirection: sortDirection || 'asc',
            },
          },
          { username, judullaporan },
          dbMssql,
        ),
    });
  }

  @UseGuards(AuthGuard)
  @Post('export')
  //@KODEPAJAK
  exportBackground(
    @Body(new ZodValidationPipe(ExportKodePajakSchema))
    body: ExportKodePajakDto,
  ): JobResult {
    const { search, filters, sortBy, sortDirection } = body;
    const queryParams = {
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || 'kode',
        sortDirection: sortDirection || 'asc',
      },
    };

    return this.exportJobService.start({
      filename: `laporan_kodepajak_${fileStamp()}.xlsx`,
      countRows: () =>
        this.kodePajakService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.kodePajakService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.kodePajakService.exportSheet,
    });
  }
}
