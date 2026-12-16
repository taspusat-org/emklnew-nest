import { PartialType } from '@nestjs/mapped-types';
import { CreatePengeluaranemklgantungheaderDto } from './create-pengeluaranemklgantungheader.dto';

export class UpdatePengeluaranemklgantungheaderDto extends PartialType(
  CreatePengeluaranemklgantungheaderDto,
) {}
