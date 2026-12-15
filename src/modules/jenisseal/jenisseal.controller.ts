import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UsePipes,
  Query,
  HttpException,
  InternalServerErrorException,
  UseGuards,
  Req,
  NotFoundException,
  Put,
  Res,
  HttpStatus,
} from '@nestjs/common';
import {
  CreateJenissealDto,
  CreateJenissealSchema,
} from './dto/create-jenisseal.dto';
import {
  UpdateJenissealDto,
  UpdateJenissealSchema,
} from './dto/update-jenisseal.dto';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from '../auth/auth.guard';
import { Response } from 'express';
import * as fs from 'fs';
import { KeyboardOnlyValidationPipe } from 'src/common/pipes/keyboardonly-validation.pipe';
import { JenissealService } from './jenisseal.service';
import { ReportJobService } from 'src/common/report/report-job.service';
import { ExportJobService } from 'src/common/report/export-job.service';
import { ExportJenissealDto, ExportJenissealSchema } from './dto/export-jenisseal.dto';
import { ReportJenissealDto, ReportJenissealSchema } from './dto/report-jenisseal.dto';

@Controller('jenisseal')
export class JenissealController {
  constructor(
    private readonly jenissealService: JenissealService,
    private readonly reportJobService: ReportJobService,
    private readonly exportJobService: ExportJobService,
  ) {}

  @UseGuards(AuthGuard)
    @Post()
    //@JENIS-SEAL
    async create(
      @Body(
        new ZodValidationPipe(CreateJenissealSchema),
        KeyboardOnlyValidationPipe,
      )
      data: CreateJenissealDto,
      @Req() req,
    ) {
      const trx = await dbMssql.transaction();
      try {
        data.modifiedby = req.user?.user?.username || 'unknown';
  
        const result = await this.jenissealService.create(data, trx);
        await trx.commit();
        return result;
      } catch (error) {
        await trx.rollback();
        console.error('Error while creating jenisseal in controller', error);
  
        if (error instanceof HttpException) {
          throw error;
        }
  
        throw new HttpException(
          {
            statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
            message: 'Failed to create jenisseal',
          },
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }
  
    @Get()
    //@JENIS-SEAL
    @UsePipes(new ZodValidationPipe(FindAllSchema))
    async findAll(@Query() query: FindAllDto) {
      const { search, page, limit, sortBy, sortDirection, isLookUp, ...filters } =
        query;
  
      const sortParams = {
        sortBy: sortBy || 'nama',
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
  
      return this.jenissealService.findAll(params, dbMssql);
    }
  
    @UseGuards(AuthGuard)
    @Put('update/:id')
    //@JENIS-SEAL
    async update(
      @Param('id') id: string,
      @Body(new ZodValidationPipe(UpdateJenissealSchema))
      data: UpdateJenissealDto,
      @Req() req,
    ) {
      const trx = await dbMssql.transaction();
      try {
        data.modifiedby = req.user?.user?.username || 'unknown';
        const result = await this.jenissealService.update(id, data, trx);
  
        await trx.commit();
        return result;
      } catch (error) {
        await trx.rollback();
        console.error('Error updating jenisseal in controller:', error);
  
        if (error instanceof HttpException) throw error;
  
        const lockTimeout =
          error?.number === 1222 ||
          error?.originalError?.info?.number === 1222 ||
          /lock request time out/i.test(error?.message ?? '');
  
        if (lockTimeout) {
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
            message: 'Failed to Update jenisseal',
          },
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }
    @UseGuards(AuthGuard)
    @Delete(':id')
    //@JENIS-SEAL
    async delete(@Param('id') id: string, @Req() req) {
      const trx = await dbMssql.transaction();
      try {
        const result = await this.jenissealService.delete(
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
        console.error('Error deleting jenisseal in controller:', error);
  
        if (error instanceof HttpException) {
          throw error;
        }
  
        throw new InternalServerErrorException('Failed to delete jenisseal');
      }
    }
  
    @UseGuards(AuthGuard)
    @Post('report')
    //@JENIS-SEAL
    async report(
      @Body(new ZodValidationPipe(ReportJenissealSchema))
      body: ReportJenissealDto,
      @Req() req,
    ) {
      const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
        body;
      const username = req.user?.user?.username ?? 'unknown';
  
      return this.reportJobService.start({
        mrtName,
        loadData: () =>
          this.jenissealService.loadReportData(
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
    async exportBackground(
      @Body(new ZodValidationPipe(ExportJenissealSchema))
      body: ExportJenissealDto,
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
          sortBy: sortBy || 'nama',
          sortDirection: (sortDirection || 'asc') as 'asc' | 'desc',
        },
      };
  
      return this.exportJobService.start({
        filename: `laporan_jenisseal_${stamp}.xlsx`,
        countRows: () =>
          this.jenissealService.countExportRows(queryParams, dbMssql),
        streamRows: () =>
          this.jenissealService.buildExportQuery(queryParams, dbMssql).stream(),
        sheet: this.jenissealService.exportSheet,
      });
    }
  
    @Get('/export')
    async exportToExcel(@Query() params: any, @Res() res: Response) {
      try {
        const { data } = await this.findAll(params);
  
        if (!Array.isArray(data)) {
          throw new Error('Data is not an array or is undefined.');
        }
  
        const tempFilePath = await this.jenissealService.exportToExcel(data);
  
        const fileStream = fs.createReadStream(tempFilePath);
  
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="laporan_jenisseal.xlsx"',
        );
  
        fileStream.pipe(res);
      } catch (error) {
        console.error('Error exporting to Excel:', error);
        res.status(500).send('Failed to export file');
      }
    }
  }
  