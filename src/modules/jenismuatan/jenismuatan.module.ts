import { Module } from '@nestjs/common';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { JenisMuatanController } from './jenismuatan.controller';
import { JenisMuatanService } from './jenismuatan.service';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LogtrailModule, ReportModule],
  controllers: [JenisMuatanController],
  providers: [JenisMuatanService],
  exports: [JenisMuatanService],
})
export class JenisMuatanModule {}
