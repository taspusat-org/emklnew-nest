import { Test, TestingModule } from '@nestjs/testing';
import { autoMocker } from 'src/test/automock';
import { KodePajakController } from './kodepajak.controller';
import { KodePajakService } from './kodepajak.service';

describe('KodePajakController', () => {
  let controller: KodePajakController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [KodePajakController],
      providers: [KodePajakService],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<KodePajakController>(KodePajakController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
