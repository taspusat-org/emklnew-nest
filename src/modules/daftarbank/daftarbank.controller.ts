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
import { DaftarBankListResult, DaftarBankService } from './daftarbank.service';
import {
  CreateDaftarBankDto,
  CreateDaftarBankSchema,
} from './dto/create-daftarbank.dto';
import {
  ExportDaftarBankDto,
  ExportDaftarBankSchema,
} from './dto/export-daftarbank.dto';
import {
  ReportDaftarBankDto,
  ReportDaftarBankSchema,
} from './dto/report-daftarbank.dto';
import {
  UpdateDaftarBankDto,
  UpdateDaftarBankSchema,
} from './dto/update-daftarbank.dto';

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
 * Setiap route WAJIB diikuti `//@DaftarBank`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag ini sama
 * dengan acos.class yang sudah tersimpan dan dipakai menu, jangan diubah.
 */
@Controller('daftarbank')
export class DaftarBankController {
  constructor(
    private readonly daftarBankService: DaftarBankService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@DaftarBank
  async create(
    @Body(
      new ZodValidationPipe(CreateDaftarBankSchema),
      KeyboardOnlyValidationPipe,
    )
    data: CreateDaftarBankDto,
    @Req() req: AuthRequest,
  ): ReturnType<DaftarBankService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.daftarBankService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA DAFTAR BANK.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Get()
  //@DaftarBank
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  async findAll(@Query() query: FindAllDto): Promise<DaftarBankListResult> {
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
    return this.daftarBankService.findAll(params, dbMssql);
  }

  @UseGuards(AuthGuard)
  @Put('update/:id')
  //@DaftarBank
  async update(
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(UpdateDaftarBankSchema),
      KeyboardOnlyValidationPipe,
    )
    data: UpdateDaftarBankDto,
    @Req() req: AuthRequest,
  ): ReturnType<DaftarBankService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.daftarBankService.update(id, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGUBAH DATA DAFTAR BANK.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  //@DaftarBank
  async delete(
    @Param('id') id: string,
    @Req() req: AuthRequest,
  ): ReturnType<DaftarBankService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.daftarBankService.delete(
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
        'GAGAL MENGHAPUS DATA DAFTAR BANK.',
      );
    }
  }

  /** Cetak LaporanDaftarBank.mrt di background; PDF diambil di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@DaftarBank
  report(
    @Body(new ZodValidationPipe(ReportDaftarBankSchema))
    body: ReportDaftarBankDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const { mrtName, search, filters, sortBy, sortDirection, judullaporan } =
      body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.daftarBankService.loadReportData(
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
  //@DaftarBank
  exportBackground(
    @Body(new ZodValidationPipe(ExportDaftarBankSchema))
    body: ExportDaftarBankDto,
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
      filename: `laporan_daftarbank_${fileStamp()}.xlsx`,
      countRows: () =>
        this.daftarBankService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.daftarBankService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.daftarBankService.exportSheet,
    });
  }
}
