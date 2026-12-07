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
  CreateTarifbiayaemklDto,
  CreateTarifbiayaemklSchema,
} from './dto/create-tarifbiayaemkl.dto';
import {
  ExportTarifbiayaemklDto,
  ExportTarifbiayaemklSchema,
} from './dto/export-tarifbiayaemkl.dto';
import {
  ReportTarifbiayaemklDto,
  ReportTarifbiayaemklSchema,
} from './dto/report-tarifbiayaemkl.dto';
import {
  UpdateTarifbiayaemklDto,
  UpdateTarifbiayaemklSchema,
} from './dto/update-tarifbiayaemkl.dto';
import {
  TarifbiayaemklListResult,
  TarifbiayaemklService,
} from './tarifbiayaemkl.service';

type AuthRequest = Request & { user?: { user?: { username?: string } } };
type JobResult = { jobId: string };

/** Sort default: urut biaya EMKL (service memetakan id ke namanya). */
const DEFAULT_SORT_BY = 'biayaemkl_id';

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
 * Setiap route WAJIB diikuti `//@TarifBiayaEmkl`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag ini =
 * acos.class; huruf kecilnya = slug halaman frontend (`/dashboard/tarifbiayaemkl`).
 */
@Controller('tarifbiayaemkl')
export class TarifbiayaemklController {
  constructor(
    private readonly tarifbiayaemklService: TarifbiayaemklService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@TarifBiayaEmkl
  async create(
    @Body(
      new ZodValidationPipe(CreateTarifbiayaemklSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateTarifbiayaemklDto,
    @Req() req: AuthRequest,
  ): ReturnType<TarifbiayaemklService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.tarifbiayaemklService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA TARIF BIAYA EMKL.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@TarifBiayaEmkl
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto): Promise<TarifbiayaemklListResult> {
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
        sortBy: sortBy || DEFAULT_SORT_BY,
        sortDirection: sortDirection || 'asc',
      },
      isLookUp: isLookUp === 'true',
    };
    // Tanpa transaksi: transaksi menahan satu koneksi pool selama request.
    return this.tarifbiayaemklService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@TarifBiayaEmkl
  async update(
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(UpdateTarifbiayaemklSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateTarifbiayaemklDto,
    @Req() req: AuthRequest,
  ): ReturnType<TarifbiayaemklService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.tarifbiayaemklService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGUBAH DATA TARIF BIAYA EMKL.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@TarifBiayaEmkl
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<TarifbiayaemklService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.tarifbiayaemklService.delete(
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
        'GAGAL MENGHAPUS DATA TARIF BIAYA EMKL.',
      );
    }
  }

  /** Cetak LaporanTarifBiayaEmkl.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@TarifBiayaEmkl
  report(
    @Body(new ZodValidationPipe(ReportTarifbiayaemklSchema))
    body: ReportTarifbiayaemklDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.tarifbiayaemklService.loadReportData(
          {
            search,
            filters: (filters ?? {}) as Record<string, string | number>,
            sort: {
              sortBy: sortBy || DEFAULT_SORT_BY,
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
  //@TarifBiayaEmkl
  exportBackground(
    @Body(new ZodValidationPipe(ExportTarifbiayaemklSchema))
    body: ExportTarifbiayaemklDto,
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
      filename: `laporan_tarifbiayaemkl_${fileStamp()}.xlsx`,
      countRows: () =>
        this.tarifbiayaemklService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.tarifbiayaemklService
          .buildExportQuery(queryParams, dbMssql)
          .stream(),
      sheet: this.tarifbiayaemklService.exportSheet,
    });
  }
}
