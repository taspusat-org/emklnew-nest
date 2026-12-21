import { Module } from '@nestjs/common';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from 'src/modules/auth/auth.module';
import { LocksModule } from 'src/modules/locks/locks.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { StatusjobService } from './statusjob.service';
import { StatusjobController } from './statusjob.controller';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LocksModule, LogtrailModule, ReportModule],
  controllers: [StatusjobController],
  providers: [StatusjobService],
  exports: [StatusjobService],
})
export class StatusjobModule {}
