import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Put,
  UseGuards,
  Req,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';
import { UserroleService } from './userrole.service';
import { CreateUserroleDto } from './dto/create-userrole.dto';
import {
  UpdateUserroleDto,
  UpdateUserroleSchema,
} from './dto/update-userrole.dto';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from '../auth/auth.guard';
import { FindAllDto, FindAllParams } from 'src/common/interfaces/all.interface';
import { ReportJobService } from 'src/common/report/report-job.service';
import { ExportJobService } from 'src/common/report/export-job.service';
import {
  ReportUserroleDto,
  ReportUserroleSchema,
} from './dto/report-userrole.dto';
import {
  ExportUserroleDto,
  ExportUserroleSchema,
} from './dto/export-userrole.dto';

@Controller('userrole')
export class UserroleController {
  constructor(
    private readonly userroleService: UserroleService,
    private readonly exportJobService: ExportJobService,
    private readonly reportJobService: ReportJobService,
  ) {}

  @UseGuards(AuthGuard)
  @Post()
  async create(@Body() createUserroleDto: CreateUserroleDto, @Req() req: any) {
    const modifiedby = req.user?.user?.username || 'unknown';
    const trx = await dbMssql.transaction();
    try {
      const result = await this.userroleService.create(
        { ...createUserroleDto, modifiedby } as any,
        trx,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  /**
   * Cetak LaporanUserRole.mrt di background; PDF diambil di
   * GET /report/download/:jobId.
   */
  @UseGuards(AuthGuard)
  @Post('report')
  async report(
    @Body(new ZodValidationPipe(ReportUserroleSchema))
    body: ReportUserroleDto,
    @Req() req: any,
  ) {
    const {
      mrtName,
      userId,
      search,
      filters,
      sortBy,
      sortDirection,
      judullaporan,
    } = body;
    const username = req.user?.user?.username ?? 'unknown';

    return this.reportJobService.start({
      mrtName,
      // Tanpa transaksi: pembacaan murni, dan job render bisa lama.
      loadData: () =>
        this.userroleService.loadReportData(
          {
            userId,
            search,
            filters: (filters ?? {}) as Record<string, string | number>,
            sort: {
              sortBy: sortBy || 'rolename',
              sortDirection: sortDirection || 'asc',
            },
          },
          { username, judullaporan },
          dbMssql,
        ),
    });
  }

  /**
   * Export Excel di background: balas jobId, progres lewat socket, file
   * diambil di GET /report/download/:jobId. Baris di-stream dari Postgres.
   */
  @UseGuards(AuthGuard)
  @Post('export')
  async exportBackground(
    @Body(new ZodValidationPipe(ExportUserroleSchema))
    body: ExportUserroleDto,
  ) {
    const { userId, search, filters, sortBy, sortDirection } = body;

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    const queryParams = {
      userId,
      search,
      filters: (filters ?? {}) as Record<string, string | number>,
      sort: {
        sortBy: sortBy || 'rolename',
        sortDirection: (sortDirection || 'asc') as 'asc' | 'desc',
      },
    };

    return this.exportJobService.start({
      filename: `laporan_userrole_${stamp}.xlsx`,
      countRows: () =>
        this.userroleService.countExportRows(queryParams, dbMssql),
      streamRows: () =>
        this.userroleService.buildExportQuery(queryParams, dbMssql).stream(),
      sheet: this.userroleService.exportSheet,
    });
  }

  @Get(':id')
  async findAll(@Param('id') id: string, @Query() query: FindAllDto) {
    const { search, page, limit, sortBy, sortDirection, ...filters } = query;

    const params: Partial<FindAllParams> = {
      search,
      filters,
      pagination: {
        page: page || 1,
        limit: limit === 0 || !limit ? undefined : limit,
      },
      sort: {
        sortBy: sortBy || 'rolename',
        sortDirection: (sortDirection || 'asc') as 'asc' | 'desc',
      },
    };

    const trx = await dbMssql.transaction();
    try {
      const result = await this.userroleService.findAll(
        String(id),
        trx,
        params,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  @UseGuards(AuthGuard)
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateUserroleSchema))
    data: UpdateUserroleDto,
    @Req() req: any,
  ) {
    const modifiedBy = req.user?.user?.username || 'unknown';

    const trx = await dbMssql.transaction();

    try {
      // JANGAN Number(): id user berupa UUID teks, Number() menghasilkan
      // NaN sehingga where('user_id', ...) tidak pernah cocok.
      const result = await this.userroleService.update(
        String(id),
        data,
        modifiedBy,
        trx,
      );

      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error('Error updating user roles:', error);
      // Pesan dari service sudah dalam bahasa Indonesia; membungkusnya ulang
      // akan menggantinya dengan pesan teknis yang lalu disamarkan jadi generik.
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'ROLE USER GAGAL DISIMPAN. SILAKAN COBA LAGI.',
      );
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    const modifiedby = req.user?.user?.username || 'unknown';
    const trx = await dbMssql.transaction();
    try {
      const result = await this.userroleService.remove(
        String(id),
        trx,
        modifiedby,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }
}
