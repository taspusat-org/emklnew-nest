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
  Res,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import { Request, Response } from 'express';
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
  ContainerExportRow,
  ContainerListResult,
  ContainerService,
} from './container.service';
import {
  CreateContainerDto,
  CreateContainerSchema,
} from './dto/create-container.dto';
import {
  ExportContainerDto,
  ExportContainerSchema,
} from './dto/export-container.dto';
import {
  ReportContainerDto,
  ReportContainerSchema,
} from './dto/report-container.dto';
import {
  UpdateContainerDto,
  UpdateContainerSchema,
} from './dto/update-container.dto';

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
 * Setiap route WAJIB diikuti `//@CONTAINER`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya.
 */
@Controller('container')
export class ContainerController {
  constructor(
    private readonly containerService: ContainerService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@CONTAINER
  async create(
    @Body(
      new ZodValidationPipe(CreateContainerSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateContainerDto,
    @Req() req: AuthRequest,
  ): ReturnType<ContainerService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.containerService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENYIMPAN DATA CONTAINER.');
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@CONTAINER
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto): Promise<ContainerListResult> {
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
    return this.containerService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@CONTAINER
  async update(
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(UpdateContainerSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateContainerDto,
    @Req() req: AuthRequest,
  ): ReturnType<ContainerService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.containerService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENGUBAH DATA CONTAINER.');
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@CONTAINER
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<ContainerService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.containerService.delete(
        id,
        trx,
        usernameOf(req),
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENGHAPUS DATA CONTAINER.');
    }
  }

  /** Cetak LaporanContainer.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@CONTAINER
  report(
    @Body(new ZodValidationPipe(ReportContainerSchema))
    body: ReportContainerDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.containerService.loadReportData(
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
  //@CONTAINER
  exportBackground(
    @Body(new ZodValidationPipe(ExportContainerSchema))
    body: ExportContainerDto,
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
      filename: `laporan_container_${fileStamp()}.xlsx`,
      countRows: () =>
        this.containerService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.containerService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.containerService.exportSheet,
    });
  }

  /** Export sinkron lama; masih dipanggil viewer STTB lewat exportContainerFn. */
  @UseGuards(AuthGuard)
  @Get('export')
  //@CONTAINER
  async exportToExcel(
    @Query(new ZodValidationPipe(FindAllSchema)) query: FindAllDto,
    @Res() res: Response,
  ): Promise<void> {
    const { search, sortBy, sortDirection, ...rest } = query;
    const filters = { ...rest } as Record<string, string | number>;
    try {
      const rows: ContainerExportRow[] =
        await this.containerService.buildExportQuery(
          {
            search,
            filters,
            sort: {
              sortBy: sortBy || 'nama',
              sortDirection: sortDirection || 'asc',
            },
          },
          dbMssql,
        );
      const buffer = await this.containerService.buildExcelBuffer(rows);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="laporan_container.xlsx"',
      );
      res.send(buffer);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGEKSPOR DATA CONTAINER.',
      );
    }
  }
}
