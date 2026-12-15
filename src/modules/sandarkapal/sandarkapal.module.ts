import { Module } from '@nestjs/common';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { SandarkapalController } from './sandarkapal.controller';
import { SandarkapalService } from './sandarkapal.service';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LogtrailModule, ReportModule],
  controllers: [SandarkapalController],
  providers: [SandarkapalService],
  exports: [SandarkapalService],
})
export class SandarkapalModule {}
