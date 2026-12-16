import { Controller, Get, Query, UseGuards, UsePipes } from '@nestjs/common';
import {
  FindAllDto,
  FindAllParams,
  FindAllSchema,
} from 'src/common/interfaces/all.interface';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from 'src/modules/auth/auth.guard';
import {
  PanjarDetailListResult,
  PanjarmuatandetailService,
} from './panjarmuatandetail.service';

/**
 * Detail panjar hanya dibaca lewat route ini; simpan/hapus selalu lewat header
 * (PanjarheaderController) dalam satu transaksi. Tag ACO sama dengan header
 * (`PANJAR-HEADER`), jadi tidak ada kelas ACO baru.
 */
@Controller('panjarmuatandetail')
export class PanjarmuatandetailController {
  constructor(
    private readonly panjarmuatandetailService: PanjarmuatandetailService,
  ) {}

  /** GET /panjarmuatandetail?panjar_id=<id header>&page=&limit=&sortBy=... */
  @UseGuards(AuthGuard)
  @Get()
  //@PANJAR-HEADER
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  findAll(
    @Query() query: FindAllDto & { panjar_id?: string },
  ): Promise<PanjarDetailListResult> {
    const {
      search,
      page,
      limit,
      sortBy,
      sortDirection,
      isLookUp: _isLookUp,
      panjar_id,
      ...filters
    } = query;

    const params: FindAllParams = {
      search,
      filters,
      // Query string selalu string (pipe tidak mentransformasi).
      pagination: { page: Number(page) || 1, limit: Number(limit) || 0 },
      sort: {
        sortBy: sortBy || 'created_at',
        sortDirection: sortDirection || 'asc',
      },
    };
    // Tanpa transaksi: pembacaan murni, transaksi menahan koneksi pool.
    return this.panjarmuatandetailService.findAll(panjar_id, params, dbMssql);
  }
}
