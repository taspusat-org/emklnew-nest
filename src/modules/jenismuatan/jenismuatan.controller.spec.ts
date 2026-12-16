import { Test, TestingModule } from '@nestjs/testing';
import { autoMocker } from 'src/test/automock';
import { JenisMuatanController } from './jenismuatan.controller';
import { JenisMuatanService } from './jenismuatan.service';

describe('JenisMuatanController', () => {
  let controller: JenisMuatanController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [JenisMuatanController],
      providers: [JenisMuatanService],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<JenisMuatanController>(JenisMuatanController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
