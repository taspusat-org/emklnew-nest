import { Module } from '@nestjs/common';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from 'src/modules/auth/auth.module';
import { LocksModule } from 'src/modules/locks/locks.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { RunningNumberModule } from 'src/modules/running-number/running-number.module';
import { PanjarmuatandetailModule } from 'src/modules/panjarmuatandetail/panjarmuatandetail.module';
import { PanjarheaderService } from './panjarheader.service';
import { PanjarheaderController } from './panjarheader.controller';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [
    UtilsModule,
    AuthModule,
    LocksModule,
    LogtrailModule,
    ReportModule,
    RunningNumberModule,
    PanjarmuatandetailModule,
  ],
  controllers: [PanjarheaderController],
  providers: [PanjarheaderService],
  exports: [PanjarheaderService],
})
export class PanjarheaderModule {}
