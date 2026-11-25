import { Module } from '@nestjs/common';
import { AuthModule } from '../../modules/auth/auth.module';
import { ReportController } from './report.controller';
import { ReportTemplateController } from './report-template.controller';
import { ReportGateway } from './report.gateway';
import { ReportJobStore } from './report-job.store';
import { ReportJobService } from './report-job.service';
import { ExportJobService } from './export-job.service';
import { ReportPdfService } from './report-pdf.service';

@Module({
  // AuthGuard di ReportController & ReportTemplateController butuh JwtService,
  // dan itu disediakan AuthModule (yang mengekspor JwtModule). Tanpa impor ini
  // Nest gagal start: "can't resolve dependencies of the AuthGuard".
  imports: [AuthModule],
  controllers: [ReportController, ReportTemplateController],
  providers: [
    ReportJobStore,
    ReportGateway,
    ReportPdfService,
    ReportJobService,
    ExportJobService,
  ],
  exports: [
    ReportJobService,
    ExportJobService,
    ReportGateway,
    ReportJobStore,
    ReportPdfService,
  ],
})
export class ReportModule {}
