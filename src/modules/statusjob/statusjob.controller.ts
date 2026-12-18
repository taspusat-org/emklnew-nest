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
} from '@nestjs/common';
import { Request } from 'express';
import { z } from 'zod';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { ExportJobService } from 'src/common/report/export-job.service';
import { ReportJobService } from 'src/common/report/report-job.service';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from 'src/modules/auth/auth.guard';
import {
  CreateStatusjobDto,
  CreateStatusjobSchema,
} from './dto/create-statusjob.dto';
import {
  ExportStatusjobDto,
  ExportStatusjobSchema,
} from './dto/export-statusjob.dto';
import { GroupStatusjobSchema } from './dto/group-statusjob.dto';
import {
  ReportStatusjobDto,
  ReportStatusjobSchema,
} from './dto/report-statusjob.dto';
import {
  UpdateStatusjobDto,
  UpdateStatusjobSchema,
} from './dto/update-statusjob.dto';
import {
  CheckValidasiResult,
  StatusJobDetailListResult,
  StatusJobGroupListResult,
  StatusjobService,
} from './statusjob.service';

type AuthRequest = Request & { user?: { user?: { username?: string } } };
type JobResult = { jobId: string };

const DEFAULT_SORT_GROUP = 'tglstatus';
const DEFAULT_SORT_DETAIL = 'job_nama';

const CheckValidasiSchema = GroupStatusjobSchema.extend({
  aksi: z.enum(['EDIT', 'DELETE'], { message: 'aksi harus EDIT atau DELETE' }),
});
type CheckValidasiDto = z.infer<typeof CheckValidasiSchema>;

// Tanggal kelompok ada di route (:tglstatus); body hanya jenis order & status.
const DeleteStatusjobSchema = GroupStatusjobSchema.omit({ tglstatus: true });
type DeleteStatusjobDto = z.infer<typeof DeleteStatusjobSchema>;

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

/** Query string -> FindAllParams (filters membawa seluruh key di luar paging/sort). */
function toParams(
  query: FindAllDto,
  defaultSortBy: string,
  defaultLimit: number,
): FindAllParams {
  const { search, page, limit, sortBy, sortDirection, isLookUp, ...filters } =
    query;
  return {
    search,
    filters,
    // Query string selalu string (pipe tidak mentransformasi).
    pagination: {
      page: Number(page) || 1,
      limit: Number(limit) || defaultLimit,
    },
    sort: {
      sortBy: sortBy || defaultSortBy,
      sortDirection: sortDirection === 'desc' ? 'desc' : 'asc',
    },
    isLookUp: isLookUp === 'true',
  };
}

/**
 * Setiap route WAJIB diikuti `//@STATUS-JOB`: regex ACO memakai pencocokan
 * lazy, jadi route tanpa tag akan memakai tag route berikutnya. Tag ini =
 * acos.class; huruf kecilnya = slug halaman frontend (`/dashboard/status-job`).
 *
 * Catch tidak membungkus HttpException: 400/404/409 dari service sampai ke
 * frontend apa adanya (bukan 500).
 */
@Controller('statusjob')
export class StatusjobController {
  constructor(
    private readonly statusjobService: StatusjobService,
    private readonly reportJobService: ReportJobService,
    private readonly exportJobService: ExportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  //@STATUS-JOB
  async create(
    @Body(new ZodValidationPipe(CreateStatusjobSchema))
    data: CreateStatusjobDto,
    @Req() req: AuthRequest,
  ): ReturnType<StatusjobService['create']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.statusjobService.create(data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENYIMPAN DATA STATUS JOB.',
      );
    }
  }

  /** Grid header: satu baris per kelompok (tanggal) pada jenis order & status terpilih. */
  @UseGuards(AuthGuard)
  @Get()
  //@STATUS-JOB
  findAll(
    @Query(new ZodValidationPipe(FindAllSchema)) query: FindAllDto,
  ): Promise<StatusJobGroupListResult> {
    // Tanpa transaksi: transaksi menahan satu koneksi pool selama request.
    return this.statusjobService.findAll(
      toParams(query, DEFAULT_SORT_GROUP, 0),
      dbMssql,
    );
  }

  /** Grid detail: job-job pada satu tanggal (:tglstatus = DD-MM-YYYY). */
  @UseGuards(AuthGuard)
  @Get('detail/:tglstatus')
  //@STATUS-JOB
  // Pipe dipasang di @Query saja: @UsePipes di level method ikut memvalidasi
  // @Param('tglstatus') (string) dengan schema objek → selalu 400.
  findDetail(
    @Param('tglstatus') tglstatus: string,
    @Query(new ZodValidationPipe(FindAllSchema)) query: FindAllDto,
  ): Promise<StatusJobDetailListResult> {
    return this.statusjobService.findDetail(
      tglstatus,
      toParams(query, DEFAULT_SORT_DETAIL, 0),
      dbMssql,
    );
  }

  @UseGuards(AuthGuard)
  @Post('check-validation')
  //@STATUS-JOB
  async checkValidasi(
    @Body(new ZodValidationPipe(CheckValidasiSchema)) body: CheckValidasiDto,
    @Req() req: AuthRequest,
  ): Promise<CheckValidasiResult> {
    const trx = await dbMssql.transaction();
    try {
      const { aksi, ...group } = body;
      const result = await this.statusjobService.checkValidasi(
        aksi,
        group,
        usernameOf(req),
        trx,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MEMERIKSA DATA STATUS JOB.',
      );
    }
  }

  /** Cetak StatusJob.mrt (satu kelompok) di background; PDF di GET /report/download/:jobId. */
  @UseGuards(AuthGuard)
  @Post('report')
  //@STATUS-JOB
  report(
    @Body(new ZodValidationPipe(ReportStatusjobSchema))
    body: ReportStatusjobDto,
    @Req() req: AuthRequest,
  ): JobResult {
    const {
      mrtName,
      judullaporan,
      search,
      filters,
      sortBy,
      sortDirection,
      ...group
    } = body;
    const username = usernameOf(req);

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.statusjobService.loadReportData(
          group,
          {
            username,
            judullaporan,
            search,
            filters: (filters ?? {}) as Record<string, string | number>,
            sort: {
              sortBy: sortBy || DEFAULT_SORT_DETAIL,
              sortDirection: sortDirection || 'asc',
            },
          },
          dbMssql,
        ),
    });
  }

  /**
   * Export Excel satu kelompok. Kelompok dicek dulu sebelum job dimulai
   * supaya kelompok yang tidak ada langsung 404.
   */
  @UseGuards(AuthGuard)
  @Post('export')
  //@STATUS-JOB
  async exportBackground(
    @Body(new ZodValidationPipe(ExportStatusjobSchema))
    body: ExportStatusjobDto,
  ): Promise<JobResult> {
    const { search, filters, sortBy, sortDirection, ...group } = body;
    const info = await this.statusjobService.loadExportGroup(group, dbMssql);
    const queryParams = {
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || DEFAULT_SORT_DETAIL,
        sortDirection: sortDirection || 'asc',
      },
    };
    const tanggal = info.tglstatus.replace(/[^0-9-]/g, '');

    return this.exportJobService.start({
      filename: `laporan_status_job_${tanggal}_${fileStamp()}.xlsx`,
      countRows: () =>
        this.statusjobService.countExportRows(group, queryParams, dbMssql),
      streamRows: () =>
        this.statusjobService
          .buildExportQuery(group, queryParams, dbMssql)
          .stream(),
      sheet: this.statusjobService.buildExportSheet(info),
    });
  }

  @UseGuards(AuthGuard)
  @Put(':tglstatus')
  //@STATUS-JOB
  async update(
    @Param('tglstatus') tglstatus: string,
    @Body(new ZodValidationPipe(UpdateStatusjobSchema))
    data: UpdateStatusjobDto,
    @Req() req: AuthRequest,
  ): ReturnType<StatusjobService['update']> {
    const trx = await dbMssql.transaction();
    try {
      data.modifiedby = usernameOf(req);
      const result = await this.statusjobService.update(tglstatus, data, trx);
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException('GAGAL MENGUBAH DATA STATUS JOB.');
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':tglstatus')
  //@STATUS-JOB
  async delete(
    @Param('tglstatus') tglstatus: string,
    @Body(new ZodValidationPipe(DeleteStatusjobSchema))
    body: DeleteStatusjobDto,
    @Req() req: AuthRequest,
  ): ReturnType<StatusjobService['delete']> {
    const trx = await dbMssql.transaction();
    try {
      const result = await this.statusjobService.delete(
        tglstatus,
        body,
        trx,
        usernameOf(req),
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'GAGAL MENGHAPUS DATA STATUS JOB.',
      );
    }
  }
}
