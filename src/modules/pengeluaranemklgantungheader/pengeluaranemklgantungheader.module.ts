import { Module } from '@nestjs/common';
import { PengeluaranemklgantungheaderService } from './pengeluaranemklgantungheader.service';
import { PengeluaranemklgantungheaderController } from './pengeluaranemklgantungheader.controller';
import { PengeluaranemklgantungdetailModule } from '../pengeluaranemklgantungdetail/pengeluaranemklgantungdetail.module';
import { UtilsModule } from 'src/utils/utils.module';
import { RedisModule } from 'src/common/redis/redis.module';
import { AuthModule } from '../auth/auth.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { RunningNumberModule } from '../running-number/running-number.module';
import { GlobalModule } from '../global/global.module';
import { LocksModule } from '../locks/locks.module';
import { ReportModule } from 'src/common/report/report.module';

@Module({
  imports: [
    PengeluaranemklgantungdetailModule,
    UtilsModule,
    RedisModule,
    AuthModule,
    LogtrailModule,
    RunningNumberModule,
    GlobalModule,
    LocksModule,
    ReportModule,
  ],
  controllers: [PengeluaranemklgantungheaderController],
  providers: [PengeluaranemklgantungheaderService],
  exports: [PengeluaranemklgantungheaderService],
})
export class PengeluaranemklgantungheaderModule {}
