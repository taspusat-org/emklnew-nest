import { Module } from '@nestjs/common';
import { ShipperprospekService } from './shipperprospek.service';
import { ShipperprospekController } from './shipperprospek.controller';
import { AuthModule } from '../auth/auth.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { UtilsModule } from 'src/utils/utils.module';
import { LocksModule } from '../locks/locks.module';
import { RedisModule } from 'src/common/redis/redis.module';
import { ReportModule } from 'src/common/report/report.module';

@Module({
  controllers: [ShipperprospekController],
  providers: [ShipperprospekService],
  imports: [
    AuthModule,
    UtilsModule,
    LocksModule,
    RedisModule,
    LogtrailModule,
    // Menyediakan ReportJobService & ExportJobService (background + socket).
    ReportModule,
  ],
})
export class ShipperprospekModule {}
