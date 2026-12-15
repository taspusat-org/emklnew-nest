import { Module } from '@nestjs/common';
import { UserroleService } from './userrole.service';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { UserroleController } from './userrole.controller';
import { AuthModule } from '../auth/auth.module';
import { UtilsModule } from 'src/utils/utils.module';
// Menyediakan ReportJobService & ExportJobService (cetak + export background).
import { ReportModule } from 'src/common/report/report.module';

@Module({
  imports: [AuthModule, UtilsModule, LogtrailModule, ReportModule],
  controllers: [UserroleController],
  providers: [UserroleService],
})
export class UserroleModule {}
