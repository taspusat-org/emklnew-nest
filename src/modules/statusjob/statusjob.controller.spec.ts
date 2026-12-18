import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ExportJobService } from 'src/common/report/export-job.service';
import { ReportJobService } from 'src/common/report/report-job.service';
import { AuthGuard } from 'src/modules/auth/auth.guard';
import { StatusjobController } from './statusjob.controller';
import { StatusjobService } from './statusjob.service';

/**
 * Tes HTTP: melewati pipe validasi controller (tes service tidak). Regresi untuk
 * GET /statusjob/detail/:tglstatus yang dulu selalu 400 karena @UsePipes level
 * method ikut memvalidasi parameter path (string) dengan schema objek.
 */
describe('StatusjobController (HTTP)', () => {
  let app: INestApplication;
  const service = {
    findAll: jest.fn(),
    findDetail: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [StatusjobController],
      providers: [
        { provide: StatusjobService, useValue: service },
        { provide: ReportJobService, useValue: {} },
        { provide: ExportJobService, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    service.findAll.mockResolvedValue({ data: [], pagination: {} });
    service.findDetail.mockResolvedValue({ data: [] });
  });

  it('GET /statusjob/detail/:tglstatus meneruskan tanggal path & query ke service', async () => {
    await request(app.getHttpServer())
      .get('/statusjob/detail/17-12-2026')
      .query({
        search: '',
        isLookUp: '',
        sortBy: 'job_text',
        sortDirection: 'asc',
        jenisOrderan: '02-AAAA',
        jenisStatusJob: '02-BBBB',
      })
      .expect(200);

    expect(service.findDetail).toHaveBeenCalledTimes(1);
    const [tglstatus, params] = service.findDetail.mock.calls[0];
    expect(tglstatus).toBe('17-12-2026');
    expect(params.filters).toMatchObject({
      jenisOrderan: '02-AAAA',
      jenisStatusJob: '02-BBBB',
    });
  });

  it('GET /statusjob/detail/:tglstatus menerima filter kolom grid detail', async () => {
    await request(app.getHttpServer())
      .get('/statusjob/detail/17-12-2026')
      .query({
        search: '',
        sortBy: 'job_text',
        sortDirection: 'asc',
        job_text: '',
        tglorder: '',
        nocontainer: 'TES',
        keterangan: '',
        jenisOrderan: '02-AAAA',
        jenisStatusJob: '02-BBBB',
      })
      .expect(200);

    const [, params] = service.findDetail.mock.calls[0];
    expect(params.filters).toMatchObject({ nocontainer: 'TES' });
  });

  it('GET /statusjob (header) tetap diterima', async () => {
    await request(app.getHttpServer())
      .get('/statusjob')
      .query({
        page: '1',
        limit: '30',
        sortBy: 'tglstatus',
        sortDirection: 'asc',
        jenisOrderan: '02-AAAA',
        jenisStatusJob: '02-BBBB',
        tglDari: '01-12-2026',
        tglSampai: '31-12-2026',
      })
      .expect(200);

    expect(service.findAll).toHaveBeenCalledTimes(1);
  });
});
