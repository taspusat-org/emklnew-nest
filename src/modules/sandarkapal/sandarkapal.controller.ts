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
  SandarkapalListResult,
  SandarkapalService,
} from './sandarkapal.service';
import {
  CreateSandarkapalDto,
  CreateSandarkapalSchema,
} from './dto/create-sandarkapal.dto';
import {
  ExportSandarkapalDto,
  ExportSandarkapalSchema,
} from './dto/export-sandarkapal.dto';
import {
  ReportSandarkapalDto,
  ReportSandarkapalSchema,
} from './dto/report-sandarkapal.dto';
import {
  UpdateSandarkapalDto,
  UpdateSandarkapalSchema,
} from './dto/update-sandarkapal.dto';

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
 * Setiap route WAJIB diikuti `//@SANDARKAPAL`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya.
 */
@Controller('sandarkapal')
export class SandarkapalController {
  constructor(
    private readonly sandarkapalService: SandarkapalService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@SANDARKAPAL
  async create(
    @Body(
      new ZodValidationPipe(CreateSandarkapalSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateSandarkapalDto,
    @Req() req: AuthRequest,
  ): ReturnType<SandarkapalService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.sandarkapalService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA SANDAR KAPAL.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@SANDARKAPAL
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto): Promise<SandarkapalListResult> {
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
        sortBy: sortBy || 'nama',
        sortDirection: sortDirection || 'asc',
      },
      isLookUp: isLookUp === 'true',
    };
    // Tanpa transaksi: transaksi menahan satu koneksi pool selama request.
    return this.sandarkapalService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@SANDARKAPAL
  async update(
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(UpdateSandarkapalSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateSandarkapalDto,
    @Req() req: AuthRequest,
  ): ReturnType<SandarkapalService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.sandarkapalService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGUBAH DATA SANDAR KAPAL.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@SANDARKAPAL
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<SandarkapalService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.sandarkapalService.delete(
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
        'GAGAL MENGHAPUS DATA SANDAR KAPAL.',
      );
    }
  }

  /** Cetak LaporanSandarKapal.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@SANDARKAPAL
  report(
    @Body(new ZodValidationPipe(ReportSandarkapalSchema))
    body: ReportSandarkapalDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.sandarkapalService.loadReportData(
          {
            search,
            filters: (filters ?? {}) as Record<string, string | number>,
            sort: {
              sortBy: sortBy || 'nama',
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
  //@SANDARKAPAL
  exportBackground(
    @Body(new ZodValidationPipe(ExportSandarkapalSchema))
    body: ExportSandarkapalDto,
  ): JobResult {
    const { search, filters, sortBy, sortDirection } = body;
    const queryParams = {
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || 'nama',
        sortDirection: sortDirection || 'asc',
      },
    };

    return this.exportJobService.start({
      filename: `laporan_sandarkapal_${fileStamp()}.xlsx`,
      countRows: () =>
        this.sandarkapalService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.sandarkapalService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.sandarkapalService.exportSheet,
    });
  }
}
