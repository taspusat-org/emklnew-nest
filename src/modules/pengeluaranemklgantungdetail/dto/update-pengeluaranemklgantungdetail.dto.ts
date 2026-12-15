import { PartialType } from '@nestjs/mapped-types';
import { CreatePengeluaranemklgantungdetailDto } from './create-pengeluaranemklgantungdetail.dto';

export class UpdatePengeluaranemklgantungdetailDto extends PartialType(
  CreatePengeluaranemklgantungdetailDto,
) {}
