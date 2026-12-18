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
  PengembalianKasGantungDetailListResult,
  PengembaliankasgantungdetailService,
} from './pengembaliankasgantungdetail.service';

/**
 * Detail pengembalian kas gantung hanya dibaca lewat route ini; simpan/hapus
 * selalu lewat header (PengembaliankasgantungheaderController) dalam satu
 * transaksi bersama bukti penerimaannya. Tag ACO sama dengan header
 * (`PENGEMBALIAN-KAS-GANTUNG`), jadi tidak ada kelas ACO baru.
 */
@Controller('pengembaliankasgantungdetail')
export class PengembaliankasgantungdetailController {
  constructor(
    private readonly pengembaliankasgantungdetailService: PengembaliankasgantungdetailService,
  ) {}

  /** GET /pengembaliankasgantungdetail?nobukti=<nobukti header>&page=&limit=&sortBy=... */
  @UseGuards(AuthGuard)
  @Get()
  //@PENGEMBALIAN-KAS-GANTUNG
  @UsePipes(new ZodValidationPipe(FindAllSchema))
  findAll(
    @Query() query: FindAllDto & { nobukti?: string },
  ): Promise<PengembalianKasGantungDetailListResult> {
    const {
      search,
      page,
      limit,
      sortBy,
      sortDirection,
      isLookUp: _isLookUp,
      nobukti,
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
    return this.pengembaliankasgantungdetailService.findAll(
      nobukti,
      params,
      dbMssql,
    );
  }
}
