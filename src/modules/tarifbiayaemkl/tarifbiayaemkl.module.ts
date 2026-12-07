import { Module } from '@nestjs/common';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { TarifbiayaemklController } from './tarifbiayaemkl.controller';
import { TarifbiayaemklService } from './tarifbiayaemkl.service';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LogtrailModule, ReportModule],
  controllers: [TarifbiayaemklController],
  providers: [TarifbiayaemklService],
  exports: [TarifbiayaemklService],
})
export class TarifbiayaemklModule {}
