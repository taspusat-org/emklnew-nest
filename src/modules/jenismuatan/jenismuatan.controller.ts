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
  CreateJenisMuatanDto,
  CreateJenisMuatanSchema,
} from './dto/create-jenismuatan.dto';
import {
  ExportJenisMuatanDto,
  ExportJenisMuatanSchema,
} from './dto/export-jenismuatan.dto';
import {
  ReportJenisMuatanDto,
  ReportJenisMuatanSchema,
} from './dto/report-jenismuatan.dto';
import {
  UpdateJenisMuatanDto,
  UpdateJenisMuatanSchema,
} from './dto/update-jenismuatan.dto';
import {
  JenisMuatanListResult,
  JenisMuatanService,
} from './jenismuatan.service';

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
 * Setiap route WAJIB diikuti `//@JenisMuatan`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag ini =
 * acos.class = slug halaman frontend (`/dashboard/jenismuatan`).
 */
@Controller('jenismuatan')
export class JenisMuatanController {
  constructor(
    private readonly jenisMuatanService: JenisMuatanService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@JenisMuatan
  async create(
    @Body(
      new ZodValidationPipe(CreateJenisMuatanSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateJenisMuatanDto,
    @Req() req: AuthRequest,
  ): ReturnType<JenisMuatanService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.jenisMuatanService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA JENIS MUATAN.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@JenisMuatan
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto): Promise<JenisMuatanListResult> {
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
    return this.jenisMuatanService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@JenisMuatan
  async update(
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(UpdateJenisMuatanSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateJenisMuatanDto,
    @Req() req: AuthRequest,
  ): ReturnType<JenisMuatanService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.jenisMuatanService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGUBAH DATA JENIS MUATAN.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@JenisMuatan
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<JenisMuatanService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.jenisMuatanService.delete(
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
        'GAGAL MENGHAPUS DATA JENIS MUATAN.',
      );
    }
  }

  /** Cetak LaporanJenisMuatan.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@JenisMuatan
  report(
    @Body(new ZodValidationPipe(ReportJenisMuatanSchema))
    body: ReportJenisMuatanDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.jenisMuatanService.loadReportData(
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
  //@JenisMuatan
  exportBackground(
    @Body(new ZodValidationPipe(ExportJenisMuatanSchema))
    body: ExportJenisMuatanDto,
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
      filename: `laporan_jenismuatan_${fileStamp()}.xlsx`,
      countRows: () =>
        this.jenisMuatanService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.jenisMuatanService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.jenisMuatanService.exportSheet,
    });
  }
}
