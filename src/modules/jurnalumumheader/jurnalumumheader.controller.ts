import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UsePipes,
  UseGuards,
  Req,
  Put,
  InternalServerErrorException,
  HttpException,
  HttpStatus,
  Res,
} from '@nestjs/common';

import { JurnalumumheaderService } from './jurnalumumheader.service';
import { CreateJurnalumumheaderDto } from './dto/create-jurnalumumheader.dto';
import { UpdateJurnalumumheaderDto } from './dto/update-jurnalumumheader.dto';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { dbMssql } from 'src/common/utils/db';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { Response } from 'express';
import * as fs from 'fs';
import { ReportJobService } from 'src/common/report/report-job.service';
import { ExportJobService } from 'src/common/report/export-job.service';
import {
  ReportJurnalumumheaderDto,
  ReportJurnalumumheaderSchema,
} from './dto/report-jurnalumumheader.dto';
import {
  ExportJurnalumumheaderDto,
  ExportJurnalumumheaderSchema,
} from './dto/export-jurnalumumheader.dto';
@Controller('jurnalumumheader')
export class JurnalumumheaderController {
  constructor(
    private readonly jurnalumumheaderService: JurnalumumheaderService,
    private readonly reportJobService: ReportJobService,
    private readonly exportJobService: ExportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  async create(@Body() data: any, @Req() req) {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = req.user?.user?.username || 'unknown';
      const result = await this.jurnalumumheaderService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();

      // PENTING: Jangan wrap HttpException dengan Error baru
      if (error instanceof HttpException) {
        throw error; // Langsung throw HttpException yang sudah ada
      }

      // Untuk error lainnya yang bukan HttpException
      throw new HttpException(
        {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: error.message || 'Internal server error',
          error: 'Internal Server Error',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
  @UseGuards(AuthGuard)
  @Get()
  //@JURNAL-UMUM
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: any) {
    // isreload dibuang di sini: sudah tak dipakai sejak findAll baca view,
    // tapi frontend masih mengirimnya dan tak boleh ikut jadi filter kolom.
    const {
      search,
      page,
      limit,
      sortBy,
      sortDirection,
      isLookUp,
      isreload,
      ...filters
    } = query;

    const sortParams = {
      sortBy: sortBy || 'nobukti',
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
      const result = await this.jurnalumumheaderService.findAll(params, trx);
      trx.commit();

      return result;
    } catch (error) {
      trx.rollback();
      console.error('Error in findAll:', error);
      throw error; // Re-throw the error to be handled by the global exception filter
    }
  }

  @UseGuards(AuthGuard)
  @Put(':id')
  //@JURNAL-UMUM
  async update(@Param('id') id: string, @Body() data: any, @Req() req) {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = req.user?.user?.username || 'unknown';

      const result = await this.jurnalumumheaderService.update(id, data, trx);

      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      // PENTING: Jangan wrap HttpException dengan Error baru
      if (error instanceof HttpException) {
        throw error; // Langsung throw HttpException yang sudah ada
      }

      // Untuk error lainnya yang bukan HttpException
      throw new HttpException(
        {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: error.message || 'Internal server error',
          error: 'Internal Server Error',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@JURNAL-UMUM
  async delete(@Param('id') id: string, @Req() req) {
    const trx = await dbMssql.transaction();
    const modifiedby = req.user?.user?.username || 'unknown';
    try {
      const result = await this.jurnalumumheaderService.delete(
        id,
        trx,
        modifiedby,
      );

      trx.commit();
      return result;
    } catch (error) {
      trx.rollback();
      console.error('Error deleting pengembalianjurnalumumheader:', error);
      if (error instanceof HttpException) throw error;
      throw new Error(
        `Error deleting pengembalianjurnalumumheader: ${error.message}`,
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get(':id')
  //@JURNAL-UMUM
  async findOne(@Param('id') id: string) {
    const trx = await dbMssql.transaction();

    try {
      const result = await this.jurnalumumheaderService.findOne(id, trx);
      trx.commit();

      return result;
    } catch (error) {
      trx.rollback();
      console.error('Error in findOne:', error);
      throw error; // Re-throw the error to be handled by the global exception filter
    }
  }
  /**
   * POST /jurnalumumheader/report
   *
   * Cetak bukti jurnal umum di background. Request langsung balas { jobId };
   * progres render dikirim lewat socket namespace `/report` (event
   * `report:progress`, room = jobId), dan PDF-nya diambil di
   * GET /report/download/:jobId.
   *
   * Beda dengan laporan daftar (mis. Group Biaya Extra) yang mencetak seluruh
   * baris hasil filter grid: LaporanJurnalUmum.mrt adalah bukti PER TRANSAKSI,
   * jadi yang dikirim frontend hanya id baris yang dicentang. Datanya dua tabel
   * — `data` (header) dan `detail` (rincian) — sesuai datasource template.
   */
  @UseGuards(AuthGuard)
  @Post('report')
  async report(
    @Body(new ZodValidationPipe(ReportJurnalumumheaderSchema))
    body: ReportJurnalumumheaderDto,
    @Req() req,
  ) {
    const { mrtName, id, judullaporan } = body;
    const username = req.user?.user?.username ?? 'unknown';

    return this.reportJobService.start({
      mrtName,
      loadData: () =>
        // Sengaja TANPA transaksi: pembacaan murni untuk laporan, dan job-nya
        // berumur panjang (render bisa menit-an). Membuka transaksi di sini
        // hanya menahan koneksi database lebih lama tanpa manfaat konsistensi.
        this.jurnalumumheaderService.loadReportData(
          id,
          { username, judullaporan },
          dbMssql,
        ),
    });
  }

  /**
   * POST /jurnalumumheader/export
   *
   * Export Excel SATU bukti jurnal umum beserta rinciannya di background —
   * cakupannya sama dengan cetak bukti, bukan daftar seluruh baris grid.
   * Request langsung balas { jobId }; progresnya dikirim lewat socket namespace
   * `/report` (kanal yang sama dengan cetak laporan), dan file-nya diambil di
   * GET /report/download/:jobId.
   *
   * Sengaja TANPA transaksi: pembacaan murni untuk export, dan job-nya berumur
   * panjang. Membuka transaksi di sini hanya menahan koneksi database.
   */
  @UseGuards(AuthGuard)
  @Post('export')
  async exportBackground(
    @Body(new ZodValidationPipe(ExportJurnalumumheaderSchema))
    body: ExportJurnalumumheaderDto,
  ) {
    const header = await this.jurnalumumheaderService.loadExportBuktiHeader(
      body.id,
      dbMssql,
    );

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const nobukti = String(header.nobukti ?? '').replace(
      /[^A-Za-z0-9_-]+/g,
      '',
    );

    return this.exportJobService.start({
      filename: `jurnal_umum_${nobukti}_${stamp}.xlsx`,
      countRows: () =>
        this.jurnalumumheaderService.countExportBuktiRows(
          header.nobukti,
          dbMssql,
        ),
      streamRows: () =>
        this.jurnalumumheaderService
          .buildExportBuktiQuery(header.nobukti, dbMssql)
          .stream(),
      sheet: this.jurnalumumheaderService.buildExportBuktiSheet(header),
    });
  }

  // @Get('/export/:id')
  // async exportToExcel(@Param('id') id: string, @Res() res: Response) {
  //   try {
  //     // Ambil data
  //     const trx = await dbMssql.transaction();
  //     const { data } = await this.jurnalumumheaderService.findOne(id, trx);

  //     if (!Array.isArray(data)) {
  //       return res
  //         .status(HttpStatus.BAD_REQUEST)
  //         .send('Data is not an array or is undefined.');
  //     }

  //     // Buat Excel file
  //     const tempFilePath = await this.jurnalumumheaderService.exportToExcel(
  //       data,
  //       trx,
  //     );

  //     // Stream file ke response
  //     res.setHeader(
  //       'Content-Type',
  //       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  //     );
  //     res.setHeader(
  //       'Content-Disposition',
  //       'attachment; filename="laporan_jurnal_umum.xlsx"',
  //     );

  //     const fileStream = fs.createReadStream(tempFilePath);
  //     fileStream.pipe(res);

  //     // Optional: hapus file temp setelah selesai streaming
  //     fileStream.on('end', () => {
  //       fs.unlink(tempFilePath, (err) => {
  //         if (err) console.error('Error deleting temp file:', err);
  //       });
  //     });
  //   } catch (error) {
  //     console.error('Error exporting to Excel:', error);
  //     return res
  //       .status(HttpStatus.INTERNAL_SERVER_ERROR)
  //       .send('Failed to export file');
  //   }
  // }
  @Post('check-validation')
  @UseGuards(AuthGuard)
  async checkValidasi(@Body() body: { aksi: string; value: any }, @Req() req) {
    const { aksi, value } = body;

    const trx = await dbMssql.transaction();
    const editedby = req.user?.user?.username;
    try {
      const forceEdit = await this.jurnalumumheaderService.checkValidasi(
        aksi,
        value,
        editedby,
        trx,
      );
      trx.commit();
      return forceEdit;
    } catch (error) {
      trx.rollback();
      console.error('Error checking validation:', error);
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('Failed to check validation');
    }
  }
}
