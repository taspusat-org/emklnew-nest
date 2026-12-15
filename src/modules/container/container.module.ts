import { Module } from '@nestjs/common';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { ContainerController } from './container.controller';
import { ContainerService } from './container.service';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LogtrailModule, ReportModule],
  controllers: [ContainerController],
  providers: [ContainerService],
  exports: [ContainerService],
})
export class ContainerModule {}
