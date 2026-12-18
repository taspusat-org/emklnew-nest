import { Module } from '@nestjs/common';
import { AkuntansiService } from './akuntansi.service';
import { AkuntansiController } from './akuntansi.controller';
import { UtilsModule } from 'src/utils/utils.module';
import { RedisModule } from 'src/common/redis/redis.module';
import { AuthModule } from '../auth/auth.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { ReportModule } from 'src/common/report/report.module';

@Module({
  imports: [
    UtilsModule,
    RedisModule,
    AuthModule,
    LogtrailModule,
    // ExportJobService: export Excel background + progres socket.
    ReportModule,
  ],
  controllers: [AkuntansiController],
  providers: [AkuntansiService],
  exports: [AkuntansiService],
})
export class AkuntansiModule {}
