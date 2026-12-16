import { Test, TestingModule } from '@nestjs/testing';
import { autoMocker } from 'src/test/automock';
import { TarifbiayaemklController } from './tarifbiayaemkl.controller';
import { TarifbiayaemklService } from './tarifbiayaemkl.service';

describe('TarifbiayaemklController', () => {
  let controller: TarifbiayaemklController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [TarifbiayaemklController],
      providers: [TarifbiayaemklService],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<TarifbiayaemklController>(TarifbiayaemklController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
