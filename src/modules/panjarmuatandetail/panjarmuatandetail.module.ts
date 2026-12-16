import { Module } from '@nestjs/common';
import { UtilsModule } from 'src/utils/utils.module';
import { AuthModule } from 'src/modules/auth/auth.module';
import { LogtrailModule } from 'src/common/logtrail/logtrail.module';
import { PanjarmuatandetailService } from './panjarmuatandetail.service';
import { PanjarmuatandetailController } from './panjarmuatandetail.controller';

@Module({
  imports: [UtilsModule, AuthModule, LogtrailModule],
  controllers: [PanjarmuatandetailController],
  providers: [PanjarmuatandetailService],
  exports: [PanjarmuatandetailService],
})
export class PanjarmuatandetailModule {}
