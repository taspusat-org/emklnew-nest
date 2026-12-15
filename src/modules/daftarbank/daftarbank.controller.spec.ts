import { Test, TestingModule } from '@nestjs/testing';
import { autoMocker } from 'src/test/automock';
import { DaftarBankController } from './daftarbank.controller';
import { DaftarBankService } from './daftarbank.service';

describe('DaftarBankController', () => {
  let controller: DaftarBankController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DaftarBankController],
      providers: [DaftarBankService],
    })
      .useMocker(autoMocker)
      .compile();

    controller = module.get<DaftarBankController>(DaftarBankController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
