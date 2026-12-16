import { Module } from '@nestjs/common';
import { PengembaliankasgantungheaderService } from './pengembaliankasgantungheader.service';
import { PengembaliankasgantungheaderController } from './pengembaliankasgantungheader.controller';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from '../auth/auth.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { RunningNumberModule } from '../running-number/running-number.module';
import { PengembaliankasgantungdetailModule } from '../pengembaliankasgantungdetail/pengembaliankasgantungdetail.module';
import { PenerimaanheaderModule } from '../penerimaanheader/penerimaanheader.module';
import { LocksModule } from '../locks/locks.module';
import { ReportModule } from 'src/common/report/report.module';

@Module({
  imports: [
    UtilsModule,
    AuthModule,
    LogtrailModule,
    RunningNumberModule,
    PengembaliankasgantungdetailModule,
    // Bukti penerimaan (dan jurnalnya) pasangan setiap pengembalian.
    PenerimaanheaderModule,
    LocksModule,
    // Menyediakan ReportJobService + ExportJobService (job background + socket).
    ReportModule,
  ],
  controllers: [PengembaliankasgantungheaderController],
  providers: [PengembaliankasgantungheaderService],
  exports: [PengembaliankasgantungheaderService],
})
export class PengembaliankasgantungheaderModule {}
