import {
  Controller,
  Get,
  Query,
  InternalServerErrorException,
  HttpException,
} from '@nestjs/common';
import { PengeluaranemklgantungdetailService } from './pengeluaranemklgantungdetail.service';
import { FindAllDto, FindAllParams } from 'src/common/interfaces/all.interface';
import { dbMssql } from 'src/common/utils/db';

@Controller('pengeluaranemklgantungdetail')
export class PengeluaranemklgantungdetailController {
  constructor(
    private readonly pengeluaranemklgantungdetailService: PengeluaranemklgantungdetailService,
  ) {}
  @Get('')
  async findAll(@Query() query: FindAllDto) {
    const { search, sortBy, sortDirection, ...filters } = query;

    const sortParams = {
      sortBy: sortBy || 'nobukti',
      sortDirection: sortDirection || 'asc',
    };

    const params: FindAllParams = {
      search,
      filters,
      sort: sortParams as { sortBy: string; sortDirection: 'asc' | 'desc' },
    };

    const trx = await dbMssql.transaction();
    try {
      const result = await this.pengeluaranemklgantungdetailService.findAll(
        params,
        trx,
      );

      trx.commit();
      return result;
    } catch (error) {
      trx.rollback();
      console.error(
        'Error fetching data pengeluaran emkl gantung detail in controller ',
        error,
        error.message,
      );
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'Failed to fetch pengeluaran emkl gantung detail in controller',
      );
    }
  }
}
