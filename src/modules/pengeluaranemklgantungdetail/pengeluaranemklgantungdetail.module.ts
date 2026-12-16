import { Module } from '@nestjs/common';
import { PengeluaranemklgantungdetailService } from './pengeluaranemklgantungdetail.service';
import { PengeluaranemklgantungdetailController } from './pengeluaranemklgantungdetail.controller';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [UtilsModule, AuthModule, LogtrailModule],
  controllers: [PengeluaranemklgantungdetailController],
  providers: [PengeluaranemklgantungdetailService],
  exports: [PengeluaranemklgantungdetailService],
})
export class PengeluaranemklgantungdetailModule {}
