import { Module } from '@nestjs/common';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { DaftarBankController } from './daftarbank.controller';
import { DaftarBankService } from './daftarbank.service';

@Module({
  // ReportModule menyediakan ReportJobService + ExportJobService.
  imports: [UtilsModule, AuthModule, LogtrailModule, ReportModule],
  controllers: [DaftarBankController],
  providers: [DaftarBankService],
  exports: [DaftarBankService],
})
export class DaftarBankModule {}
