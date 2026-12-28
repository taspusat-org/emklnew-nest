import {
  Controller,
  Get,
  Post,
  Body,
  Put,
  Param,
  Delete,
  UseGuards,
  Req,
  HttpException,
  HttpStatus,
  UsePipes,
  Query,
  NotFoundException,
  InternalServerErrorException,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import * as fs from 'fs';
import { AsalkapalService } from './asalkapal.service';
import {
  CreateAsalKapalDto,
  CreateAsalKapalSchema,
} from './dto/create-asalkapal.dto';
import {
  UpdateAsalKapalDto,
  UpdateAsalKapalSchema,
} from './dto/update-asalkapal.dto';
import {
  ExportAsalKapalDto,
  ExportAsalKapalSchema,
} from './dto/export-asalkapal.dto';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from '../auth/auth.guard';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { KeyboardOnlyValidationPipe } from 'src/common/pipes/keyboardonly-validation.pipe';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { ExportJobService } from 'src/common/report/export-job.service';
import { ReportJobService } from 'src/common/report/report-job.service';
import {
  ReportAsalKapalDto,
  ReportAsalKapalSchema,
} from './dto/report-asalkapal.dto';

const isLockTimeout = (error: any): boolean =>
  error?.code === '55P03' ||
  error?.number === 1222 ||
  error?.originalError?.info?.number === 1222 ||
  /lock (request time out|timeout)/i.test(error?.message ?? '');

@Controller('asalkapal')
export class AsalkapalController {
  constructor(
    private readonly asalkapalService: AsalkapalService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@ASALKAPAL
  async create(
    @Body(
      new ZodValidationPipe(CreateAsalKapalSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateAsalKapalDto,
    @Req() req,
  ) {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = req.user?.user?.username || 'unknown';

      const result = await this.asalkapalService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error('Error while creating asalkapal in controller', error);

      if (error instanceof HttpException) {
        throw error;
      }

      throw new HttpException(
        {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Failed to create asal kapal',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @Get()
  //@ASALKAPAL
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto) {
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
        sortBy: sortBy || 'cabang',
        sortDirection: sortDirection || 'asc',
      },
      isLookUp: isLookUp === 'true',
    };
    // Endpoint baca tanpa transaksi: transaksi menahan satu koneksi pool
    // selama request, sementara grid menembak beberapa halaman sekaligus.
    return this.asalkapalService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@ASALKAPAL
  async update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateAsalKapalSchema))
    data: UpdateAsalKapalDto,
    @Req() req,
  ) {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = req.user?.user?.username || 'unknown';

      const result = await this.asalkapalService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error('Error updating asalkapal in controller:', error);

      if (error instanceof HttpException) throw error;

      if (isLockTimeout(error)) {
        throw new HttpException(
          {
            statusCode: HttpStatus.CONFLICT,
            message: 'Data sedang diproses transaksi lain, silakan coba lagi.',
          },
          HttpStatus.CONFLICT,
        );
      }

      throw new HttpException(
        {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Failed to update asal kapal',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@ASALKAPAL
  async delete(@Param('id') id: string, @Req() req) {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.asalkapalService.delete(
        id,
        trx,
        req.user?.user?.username,
      );

      if (result.status === 404) {
        throw new NotFoundException(result.message);
      }

      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error('Error deleting asalkapal in controller:', error);

      if (error instanceof HttpException) {
        throw error;
      }

      throw new InternalServerErrorException('Failed to delete asal kapal');
    }
  }

  /** Cetak LaporanAsalKapal.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  report(
    @Body(new ZodValidationPipe(ReportAsalKapalSchema))
    body: ReportAsalKapalDto,
    @Req() req,
  ) {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = req.user?.user?.username ?? 'unknown';

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.asalkapalService.loadReportData(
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
  exportBackground(
    @Body(new ZodValidationPipe(ExportAsalKapalSchema))
    body: ExportAsalKapalDto,
  ): { jobId: string } {
    const { search, filters, sortBy, sortDirection } = body;

    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    const queryParams: Pick<FindAllParams, 'search' | 'filters' | 'sort'> = {
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || 'cabang',
        sortDirection: sortDirection || 'asc',
      },
    };

    return this.exportJobService.start({
      filename: `laporan_asalkapal_${stamp}.xlsx`,
      countRows: () =>
        this.asalkapalService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.asalkapalService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.asalkapalService.exportSheet,
    });
  }

  @Post('report-byselect')
  async findAllByIds(@Body() ids: { id: string }[]) {
    return this.asalkapalService.findAllByIds(ids);
  }

  @Get('/export')
  async exportToExcel(@Query() params: any, @Res() res: Response) {
    try {
      const { data } = await this.findAll(params);

      if (!Array.isArray(data)) {
        throw new Error('Data is not an array or is undefined.');
      }

      const tempFilePath = await this.asalkapalService.exportToExcel(data);
      const fileStream = fs.createReadStream(tempFilePath);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="laporan_asalkapal.xlsx"',
      );

      fileStream.pipe(res);
    } catch (error) {
      console.error('Error exporting to Excel:', error);
      res.status(500).send('Failed to export file');
    }
  }

  @Post('/export-byselect')
  async exportToExcelBySelect(
    @Body() ids: { id: string }[],
    @Res() res: Response,
  ) {
    try {
      const data = await this.asalkapalService.findAllByIds(ids);
      const tempFilePath = await this.asalkapalService.exportToExcel(data);
      const fileStream = fs.createReadStream(tempFilePath);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="laporan_asalkapal.xlsx"',
      );

      fileStream.pipe(res);
    } catch (error) {
      console.error('Error exporting to Excel:', error);
      res.status(500).send('Failed to export file');
    }
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.asalkapalService.getById(id, dbMssql);
  }
}
