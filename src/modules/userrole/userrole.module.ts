import { Module } from '@nestjs/common';
import { UserroleService } from './userrole.service';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { UserroleController } from './userrole.controller';
import { AuthModule } from '../auth/auth.module';
import { UtilsModule } from 'src/utils/utils.module';

@Module({
  imports: [AuthModule, UtilsModule, LogtrailModule],
  controllers: [UserroleController],
  providers: [UserroleService],
})
export class UserroleModule {}
