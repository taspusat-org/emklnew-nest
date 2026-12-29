import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  UseGuards,
  UsePipes,
  Query,
  InternalServerErrorException,
  Req,
  HttpException,
  HttpStatus,
  Put,
  NotFoundException,
} from '@nestjs/common';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import {
  CreateShipperprospekDto,
  CreateShipperprospekSchema,
  UpdateShipperprospekDto,
  UpdateShipperprospekSchema,
} from './dto/create-shipperprospek.dto';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from '../auth/auth.guard';
import { ShipperprospekService } from './shipperprospek.service';
import { InjectMethodPipe } from 'src/common/pipes/inject-method.pipe';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { KeyboardOnlyValidationPipe } from 'src/common/pipes/keyboardonly-validation.pipe';
import { ReportJobService } from 'src/common/report/report-job.service';
import { ExportJobService } from 'src/common/report/export-job.service';
import {
  ReportShipperprospekDto,
  ReportShipperprospekSchema,
} from './dto/report-shipperprospek.dto';
import {
  ExportShipperprospekDto,
  ExportShipperprospekSchema,
} from './dto/export-shipperprospek.dto';

@Controller('shipperprospek')
export class ShipperprospekController {
  constructor(
    private readonly shipperprospekService: ShipperprospekService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@SHIPPER-PROSPEK
  async create(
    @Body(
      new InjectMethodPipe('create'),
      new ZodValidationPipe(CreateShipperprospekSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateShipperprospekDto,
    @Req() req,
  ) {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = req.user?.user?.username || 'unknown';

      const result = await this.shipperprospekService.create(data, trx);

      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error(
        'Error while creating Shipper Prospek in controller',
        error,
      );

      if (error instanceof HttpException) {
        throw error;
      }

      throw new HttpException(
        {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'SHIPPER PROSPEK GAGAL DISIMPAN. SILAKAN COBA LAGI.',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @Get()
  //@SHIPPER-PROSPEK
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto) {
    const { search, page, limit, sortBy, sortDirection, isLookUp, ...filters } =
      query;

    const sortParams = {
      sortBy: sortBy || 'namashipperprospek',
      sortDirection: sortDirection || 'asc',
    };
    const pagination = {
      page: page || 1,
      limit: limit === 0 || !limit ? undefined : limit,
    };
    const params: FindAllParams = {
      search,
      filters,
      pagination,
      sort: sortParams as { sortBy: string; sortDirection: 'asc' | 'desc' },
      isLookUp: isLookUp === 'true',
    };
    const trx = await dbMssql.transaction();
    try {
      const result = await this.shipperprospekService.findAll(params, trx);
      trx.commit();
      return result;
    } catch (error) {
      trx.rollback();
      console.error('Error fetching all shipper prospek:', error);
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA SHIPPER PROSPEK.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Put(':id')
  //@SHIPPER-PROSPEK
  async update(
    @Param('id') dataId: string,
    @Body(
      new InjectMethodPipe('update'),
      new ZodValidationPipe(UpdateShipperprospekSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateShipperprospekDto,
    @Req() req,
  ) {
    const trx = await dbMssql.transaction();

    try {
      data.modifiedby = req.user?.user?.username || 'unknown';

      const result = await this.shipperprospekService.update(dataId, data, trx);

      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error(
        'Error while updating Shipper Prospek in controller:',
        error,
      );

      if (error instanceof HttpException) {
        throw error;
      }

      throw new HttpException(
        {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'SHIPPER PROSPEK GAGAL DISIMPAN. SILAKAN COBA LAGI.',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@SHIPPER-PROSPEK
  async delete(@Param('id') id: string, @Req() req) {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.shipperprospekService.delete(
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
      console.error(
        'Error deleting data shipper prospek in controller: ',
        error,
      );

      if (error instanceof HttpException) {
        throw error;
      }

      throw new InternalServerErrorException(
        'SHIPPER PROSPEK GAGAL DIHAPUS. SILAKAN COBA LAGI.',
      );
    }
  }

  @Post('check-validation')
  @UseGuards(AuthGuard)
  async checkValidasi(@Body() body: { aksi: string; value: any }, @Req() req) {
    const { aksi, value } = body;
    const trx = await dbMssql.transaction();
    const editedby = req.user?.user?.username;

    try {
      const forceEdit = await this.shipperprospekService.checkValidasi(
        aksi,
        value,
        editedby,
        trx,
      );
      await trx.commit();
      return forceEdit;
    } catch (error) {
      await trx.rollback();
      console.error('Error checking validation:', error);
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('Failed to check validation');
    }
  }

  /**
   * Export Excel di background: balas jobId, progres lewat socket, file
   * diambil di GET /report/download/:jobId. Baris di-stream dari Postgres
   * supaya export seluruh tabel tidak menahan request sampai selesai.
   */
  @UseGuards(AuthGuard)
  @Post('export')
  async exportBackground(
    @Body(new ZodValidationPipe(ExportShipperprospekSchema))
    body: ExportShipperprospekDto,
  ) {
    const { search, filters, sortBy, sortDirection } = body;

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    const queryParams = {
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || 'namashipperprospek',
        sortDirection: (sortDirection || 'asc') as 'asc' | 'desc',
      },
    };

    return this.exportJobService.start({
      filename: `laporan_shipperprospek_${stamp}.xlsx`,
      countRows: () =>
        this.shipperprospekService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.shipperprospekService
          .buildExportQuery(queryParams, dbMssql)
          .stream(),
      sheet: this.shipperprospekService.exportSheet,
    });
  }

  /** Cetak LaporanShipperProspek.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  async report(
    @Body(new ZodValidationPipe(ReportShipperprospekSchema))
    body: ReportShipperprospekDto,
    @Req() req,
  ) {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = req.user?.user?.username ?? 'unknown';

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.shipperprospekService.loadReportData(
          {
            search,
            filters: (filters ?? {}) as Record<string, string | number>,
            sort: {
              sortBy: sortBy || 'namashipperprospek',
              sortDirection: sortDirection || 'asc',
            },
          },
          { username, judullaporan },
          dbMssql,
        ),
    });
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.shipperprospekService.getById(id, trx);
      if (!result) {
        throw new Error('Data not found');
      }

      await trx.commit();
      return result;
    } catch (error) {
      console.error('Error fetching data by id:', error);

      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new Error('Failed to fetch data by id');
    }
  }
}
