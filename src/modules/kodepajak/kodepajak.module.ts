import { Module } from '@nestjs/common';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { KodePajakController } from './kodepajak.controller';
import { KodePajakService } from './kodepajak.service';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LogtrailModule, ReportModule],
  controllers: [KodePajakController],
  providers: [KodePajakService],
  exports: [KodePajakService],
})
export class KodePajakModule {}
