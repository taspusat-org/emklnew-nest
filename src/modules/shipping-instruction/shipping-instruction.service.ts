import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { Column, Workbook } from 'exceljs';
import { LocksService } from '../locks/locks.service';
import { GlobalService } from '../global/global.service';
import { RedisService } from 'src/common/redis/redis.service';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import {
  withUuidV7,
  formatDateToSQL,
  calculateItemIndex,
  getFetchedPages,
  UtilsService,
  escapeLike,
} from 'src/utils/utils.service';
import { RunningNumberService } from '../running-number/running-number.service';
import { ShippingInstructionDetailService } from '../shipping-instruction-detail/shipping-instruction-detail.service';
import { ShippingInstructionDetailRincianService } from '../shipping-instruction-detail-rincian/shipping-instruction-detail-rincian.service';
import { dbMssql } from 'src/common/utils/db';

@Injectable()
export class ShippingInstructionService {
  private readonly logger = new Logger(ShippingInstructionService.name);
  private readonly tableName: string = 'shippinginstructionheader';
  private readonly viewName: string = 'vshippinginstructionheader';

  constructor(
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly globalService: GlobalService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
    private readonly shippingInstructionDetailService: ShippingInstructionDetailService,
    private readonly shippingInstructionDetailRincianService: ShippingInstructionDetailRincianService,
  ) {}

  async create(data: any, trx: any) {
    try {
      const formattedTglBukti = formatDateToSQL(data.tglbukti);
      const updated_at = this.utilsService.getTime();
      const created_at = this.utilsService.getTime();

      const getFormatShipping = await trx('parameter')
        .select('id', 'grp', 'subgrp')
        .where('grp', 'NOMOR SHIPPING INSTRUCTION')
        .where('kelompok', 'SHIPPING INSTRUCTION')
        .first();

      const nomorBukti = await this.runningNumberService.generateRunningNumber(
        trx,
        getFormatShipping.grp,
        getFormatShipping.subgrp,
        this.tableName,
        String(formattedTglBukti),
      );

      const headerData = {
        nobukti: nomorBukti,
        tglbukti: formattedTglBukti,
        schedule_id: data.schedule_id,
        statusformat: getFormatShipping.id,
        modifiedby: data.modifiedby,
        created_at,
        updated_at,
      };

      const insertedItems = await trx(this.tableName)
        .insert(await withUuidV7(trx, headerData))
        .returning('*');
      const newItem = insertedItems[0];

      if (data.details && data.details.length > 0) {
        // const detailsData = details.map((detail: any) => ({
        //   ...detail,
        //   nobukti: newItem.nobukti,
        //   shippinginstruction_id: newItem.id,
        //   modifiedby: modifiedby,
        //   created_at,
        //   updated_at
        // }));

        const shippingdetail = data.details.map((detail: any) => {
          // Susun payload untuk rincian, tidak langsung set rincian mentah
          let rincianPayload: any[] = [];
          if (
            Array.isArray(detail.detailsrincian) &&
            detail.detailsrincian.length > 0
          ) {
            rincianPayload = detail.detailsrincian.map((rincian: any) => ({
              id: '0',
              nobukti: newItem.nobukti,
              shippinginstructiondetail_id: detail.id || 0,
              shippinginstructiondetail_nobukti:
                detail.shippinginstructiondetail_nobukti || '',
              orderanmuatan_nobukti: rincian.orderanmuatan_nobukti,
              comodity: rincian.comodity,
              keterangan: rincian.keterangan,
              info: rincian.info,
              modifiedby: headerData.modifiedby,
              created_at: headerData.created_at,
              updated_at: headerData.updated_at,
            }));
          }

          return {
            id: '0',
            orderan_id: detail.orderan_id,
            nobukti: newItem.nobukti,
            shippinginstructiondetail_nobukti:
              detail.shippinginstructiondetail_nobukti || '',
            tglbukti: formattedTglBukti,
            shippinginstruction_id: newItem.id,
            asalpelabuhan: detail.asalpelabuhan,
            keterangan: detail.keterangan,
            consignee: detail.consignee,
            shipper: detail.shipper,
            comodity: detail.comodity,
            notifyparty: detail.notifyparty,
            totalgw: detail.totalgw,
            emkl_id: detail.emkl_id,
            containerpelayaran_id: detail.containerpelayaran_id,
            tujuankapal_id: detail.tujuankapal_id,
            daftarbl_id: detail.daftarbl_id,
            info: detail.info,
            modifiedby: headerData.modifiedby,
            created_at: headerData.created_at,
            updated_at: headerData.updated_at,
            detailsrincian: rincianPayload,
          };
        });

        await this.shippingInstructionDetailService.create(
          shippingdetail,
          newItem.id,
          trx,
        );
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: `ADD SHIPPING INSTRUCTION HEADER`,
          idtrans: newItem.id,
          nobuktitrans: newItem.id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: newItem.modifiedby,
        },
        trx,
      );

      // Posisi dihitung lewat COUNT; yang ditarik hanya window grid-nya, bukan
      // seluruh hasil filter.
      const { itemIndex, pageNumber, fetchedPages, pagedData } =
        await this.resolveGridPosition(trx, newItem.id, data);

      return {
        newItem,
        itemIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      console.error(
        'Error process approval creating shipping instruction in service:',
        error.message,
      );
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error process approval creating shipping instruction in service',
      );
    }
  }

  /**
   * Periode diturunkan ke vshippinginstructionheader lewat GUC
   * (`tas.si_tgldari`, `tas.si_tglsampai`), bukan sebagai predikat di query
   * luar: view menyaring shippinginstructionheader SEBELUM LEFT JOIN
   * schedulekapal/pelayaran/kapal/tujuankapal, jadi keempat join itu hanya kena
   * baris satu periode.
   *
   * `set_config(..., true)` hanya hidup selama transaksi, jadi tidak bocor ke
   * request lain lewat connection pool — tapi juga berarti WAJIB dipanggil
   * ulang di setiap transaksi yang membaca view ini.
   */
  private async setDateRangeSessionContext(
    trx: any,
    filters: Record<string, any> | undefined,
  ): Promise<void> {
    // Tiap batas berdiri SENDIRI. Versi sebelumnya baru mengisi GUC kalau
    // tglDari DAN tglSampai dua-duanya ada, sehingga periode separuh terbuka
    // diam-diam berubah jadi "tanpa filter" — di tabel besar itu berarti grid
    // menghitung dan menyortir seluruh tabel.
    const tglDari = filters?.tglDari
      ? String(formatDateToSQL(String(filters.tglDari)))
      : '';
    const tglSampai = filters?.tglSampai
      ? String(formatDateToSQL(String(filters.tglSampai)))
      : '';

    await trx.raw(
      `SELECT set_config('tas.si_tgldari', ?, true),
              set_config('tas.si_tglsampai', ?, true)`,
      [tglDari, tglSampai],
    );
  }

  private baseQuery(trx: any) {
    return trx(`${this.viewName} as u`);
  }

  private selectColumns(trx: any) {
    return [
      'u.id',
      'u.nobukti',
      trx.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
      'u.schedule_id',
      'u.modifiedby',
      trx.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      trx.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      'u.voyberangkat',
      'u.pelayaran_id',
      'u.pelayaran_nama',
      'u.kapal_id',
      'u.kapal_nama',
      trx.raw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') as tglberangkat"),
      'u.tujuankapal_id',
      'u.tujuankapal_nama',
    ];
  }

  /** Kolom ORDER BY yang dipakai grid, dipetakan dari sortBy yang dikirim UI. */
  private resolveSortColumn(sortBy?: string): string {
    switch (sortBy) {
      case 'pelayaran_text':
        return 'u.pelayaran_nama';
      case 'kapal_text':
        return 'u.kapal_nama';
      case 'tujuankapal_text':
        return 'u.tujuankapal_nama';
      default:
        // Fallback wajib: create/update memanggil ini dengan payload yang
        // kadang tidak membawa sortBy, dan `u.undefined` bikin query gagal.
        return `u.${sortBy || 'nobukti'}`;
    }
  }

  /**
   * Posisi 1-based baris `id` pada urutan grid — dihitung lewat COUNT, bukan
   * dengan menarik seluruh baris hasil filter ke memori lalu findIndex.
   *
   * Pemanggil WAJIB sudah memanggil setDateRangeSessionContext di transaksi
   * yang sama, karena hitungan ini membaca view.
   */
  private async resolvePosition(
    trx: any,
    id: string,
    filters: Record<string, any> | undefined,
    search: string | undefined,
    sortBy: string,
    sortDirection: string,
  ): Promise<number> {
    const orderCol = this.resolveSortColumn(sortBy);
    const dir = sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

    const existingData = await this.baseQuery(trx)
      .select({ posval: orderCol })
      .where('u.id', id)
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .first();
    if (!existingData || existingData.posval === null) return 1;

    // Nilai dibandingkan lewat subquery (bukan dikirim balik dari JS) supaya
    // jam tidak bergeser zona waktu, dan id ikut dibandingkan karena findAll
    // mengurutkan nilai kembar menurut id.
    const nilaiBaris = () =>
      this.baseQuery(trx).select({ v: orderCol }).where('u.id', id).limit(1);

    const resultposition = await this.baseQuery(trx)
      .count('* as posisi')
      .where((qb: any) =>
        qb
          .where(orderCol, dir === 'desc' ? '>' : '<', nilaiBaris())
          .orWhere((q: any) =>
            q.where(orderCol, '=', nilaiBaris()).andWhere('u.id', '<=', id),
          ),
      )
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .first();

    const posisi = Number(resultposition?.posisi ?? 0);
    return posisi > 0 ? posisi : 1;
  }

  /**
   * Posisi baris hasil simpan plus isi window grid-nya (pola alatbayar/hutang):
   * `itemIndex` = index di dalam gabungan `pagedData`, bukan index absolut.
   * Kegagalan di sini TIDAK boleh menggagalkan simpan yang sudah berhasil.
   */
  private async resolveGridPosition(
    trx: any,
    id: string,
    data: any,
  ): Promise<{
    itemIndex: number;
    pageNumber: number;
    fetchedPages: number[];
    pagedData: Record<number, any[]>;
  }> {
    const limit = Number(data?.limit) > 0 ? Number(data.limit) : 50;
    try {
      const sortBy = data?.sortBy || 'nobukti';
      const sortDirection =
        String(data?.sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
      const search = data?.search ?? '';
      const filters = data?.filters ?? {};

      await this.setDateRangeSessionContext(trx, filters);
      const posisi = await this.resolvePosition(
        trx,
        id,
        filters,
        search,
        sortBy,
        sortDirection,
      );

      const totalItems = await this.countExportRows({ search, filters }, trx);
      const totalPages = Math.max(1, Math.ceil(totalItems / limit));
      const pageNumber = Math.ceil(posisi / limit);
      const fetchedPages = getFetchedPages(pageNumber, totalPages);

      const { data: allFetchedData } = await this.findAll(
        {
          search,
          filters,
          pagination: {
            page: fetchedPages[0],
            limit: fetchedPages.length * limit,
            customOffset: (fetchedPages[0] - 1) * limit,
          },
          sort: { sortBy, sortDirection },
          isLookUp: false,
        },
        trx,
      );

      const pagedData: Record<number, any[]> = {};
      fetchedPages.forEach((page, i) => {
        pagedData[page] = allFetchedData.slice(i * limit, (i + 1) * limit);
      });
      const itemIndex = calculateItemIndex(posisi, fetchedPages, limit);

      await this.redisService.set(
        `${this.tableName}-page-${pageNumber}`,
        JSON.stringify(allFetchedData),
      );

      return {
        itemIndex: itemIndex.zeroBasedIndex < 0 ? 0 : itemIndex.zeroBasedIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      this.logger.warn(
        `Simpan shipping instruction ${id} berhasil, tetapi posisi grid pasca-simpan gagal dihitung: ${error?.message}`,
      );
      return { itemIndex: 0, pageNumber: 1, fetchedPages: [1], pagedData: {} };
    }
  }

  private applyFilters(
    qb: any,
    filters: Record<string, any> | undefined,
    search?: string,
  ): void {
    const excludeSearchKeys = ['tglDari', 'tglSampai'];
    const searchFields = Object.keys(filters || {}).filter(
      (k) => !excludeSearchKeys.includes(k),
    );

    if (search) {
      const sanitized = escapeLike(String(search).trim());
      qb.where((inner: any) => {
        searchFields.forEach((field) => {
          if (field === 'tglbukti') {
            inner.orWhereRaw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') ilike ?", [
              `%${sanitized}%`,
            ]);
          } else if (field === 'tglberangkat') {
            inner.orWhereRaw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') ilike ?", [
              `%${sanitized}%`,
            ]);
          } else if (field === 'created_at' || field === 'updated_at') {
            inner.orWhereRaw(
              `TO_CHAR(u.${field}, 'DD-MM-YYYY HH24:MI:SS') ilike ?`,
              [`%${sanitized}%`],
            );
          } else if (field === 'pelayaran_text') {
            inner.orWhere('u.pelayaran_nama', 'ilike', `%${sanitized}%`);
          } else if (field === 'kapal_text') {
            inner.orWhere('u.kapal_nama', 'ilike', `%${sanitized}%`);
          } else if (field === 'tujuankapal_text') {
            inner.orWhere('u.tujuankapal_nama', 'ilike', `%${sanitized}%`);
          } else {
            inner.orWhere(`u.${field}`, 'ilike', `%${sanitized}%`);
          }
        });
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      if (excludeSearchKeys.includes(key)) return;
      if (rawValue === null || rawValue === undefined || rawValue === '')
        return;

      const value = escapeLike(String(rawValue));
      if (key === 'tglbukti') {
        qb.andWhereRaw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') ilike ?", [
          `%${value}%`,
        ]);
      } else if (key === 'tglberangkat') {
        qb.andWhereRaw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') ilike ?", [
          `%${value}%`,
        ]);
      } else if (key === 'created_at' || key === 'updated_at') {
        qb.andWhereRaw(`TO_CHAR(u.${key}, 'DD-MM-YYYY HH24:MI:SS') ilike ?`, [
          `%${value}%`,
        ]);
      } else if (key === 'pelayaran_text') {
        qb.andWhere('u.pelayaran_nama', 'ilike', `%${value}%`);
      } else if (key === 'kapal_text') {
        qb.andWhere('u.kapal_nama', 'ilike', `%${value}%`);
      } else if (key === 'tujuankapal_text') {
        qb.andWhere('u.tujuankapal_nama', 'ilike', `%${value}%`);
      } else {
        qb.andWhere(`u.${key}`, 'ilike', `%${value}%`);
      }
    });
  }

  async findAll(
    { search, filters, pagination, sort, isLookUp }: FindAllParams,
    trx: any,
  ) {
    try {
      const { page = 1 } = pagination ?? {};
      // customOffset: offset absolut, dipakai grid saat window pagination harus
      // mulai dari halaman yang BUKAN kelipatan ukuran window (mis. setelah
      // simpan, baris baru ada di halaman terakhir dan window digeser mundur
      // supaya tidak cuma berisi satu baris). Tanpa ini offset selalu
      // (page - 1) * limit sehingga awal window terkunci ke kelipatan saja.
      const customOffset = pagination?.customOffset;
      let limit = pagination?.limit ?? 0;

      const sortBy = sort?.sortBy || 'nobukti';
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

      await this.setDateRangeSessionContext(trx, filters);

      // count(*), BUKAN count(u.id): tanpa kolom heap yang harus dibaca,
      // Postgres bisa menyelesaikan COUNT lewat Index Only Scan di
      // idx_shippinginstructionheader_tglbukti dan membuang LEFT JOIN
      // schedulekapal yang tidak dirujuk. Jumlahnya sama — id NOT NULL dan ada
      // di sisi FROM view, bukan sisi yang di-LEFT JOIN.
      const countResult = await this.baseQuery(trx)
        .count('* as total')
        .modify((qb: any) => this.applyFilters(qb, filters, search))
        .first();
      const total = Number(countResult?.total ?? 0);

      if (isLookUp) {
        // Hasil lookup > 500 baris: jangan tarik semuanya, biarkan komponen
        // LookUp beralih ke pencarian server-side.
        if (total > 500) {
          return {
            data: [],
            type: 'json',
            total,
            pagination: {
              currentPage: 1,
              totalPages: 0,
              totalItems: total,
              itemsPerPage: 0,
            },
          };
        }
        limit = 0; // <= 500: kirim seluruh baris, difilter di client.
      }

      const query = this.baseQuery(trx).select(this.selectColumns(trx));
      query.modify((qb: any) => this.applyFilters(qb, filters, search));

      const orderCol = this.resolveSortColumn(sortBy);
      query.orderBy(orderCol, sortDirection);
      // Urutan HARUS total/deterministik. Kolom seperti pelayaran_nama atau
      // tglbukti penuh baris kembar; tanpa tiebreaker unik, dua request dengan
      // OFFSET berbeda bisa memulangkan baris yang sama dua kali (atau
      // melewatkannya) saat grid menggeser window.
      if (orderCol !== 'u.id') {
        query.orderBy('u.id', 'asc');
      }

      if (limit > 0) {
        const offset =
          typeof customOffset === 'number' && customOffset >= 0
            ? customOffset
            : (page - 1) * limit;
        query.offset(offset).limit(limit);
      }

      const data = await query;
      const totalPages = limit > 0 ? Math.ceil(total / limit) : 1;
      const responseType = total > 500 ? 'json' : 'local';

      return {
        data,
        type: responseType,
        total,
        pagination: {
          currentPage: Number(page),
          totalPages,
          totalItems: total,
          itemsPerPage: limit > 0 ? limit : total,
        },
      };
    } catch (error) {
      console.error('Error to findAll Shipping Instruction', error);
      throw new InternalServerErrorException('Failed to fetch data');
    }
  }

  async findOne(id: string, trx: any) {
    try {
      await this.setDateRangeSessionContext(trx, undefined);

      const query = trx(`${this.viewName} as u`)
        .select([
          'u.id',
          'u.nobukti',
          'u.schedule_id',
          trx.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
          'u.modifiedby',
          trx.raw(
            "TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
          ),
          trx.raw(
            "TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
          ),
          trx.raw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') as tglberangkat"),
          'u.kapal_id',
          'u.kapal_nama',
        ])
        .where('u.id', id);

      const data = await query;

      const params: FindAllParams = { search: '', filters: {} };
      const getDetail = await this.shippingInstructionDetailService.findAll(
        id,
        trx,
        params,
      );

      let mergedDetails: any[] = [];
      if (getDetail?.data && getDetail.data.length > 0) {
        mergedDetails = await Promise.all(
          getDetail.data.map(async (detail) => {
            const getRincian =
              await this.shippingInstructionDetailRincianService.findAll(
                detail.id,
                trx,
                params,
              );

            return {
              ...detail,
              rincian: getRincian.data || [], // assuming your service returns { data: [...] }
            };
          }),
        );
      }

      const result = {
        header: data,
        detail: mergedDetails, // merge details (each already has rincian)
      };

      return {
        data: result,
      };
    } catch (error) {
      console.error('Error fetching data shipping instruction by id:', error);
      throw new Error('Failed to fetch data shipping instruction by id');
    }
  }

  async update(id: string, data: any, trx: any) {
    try {
      let updatedData;
      const updated_at = this.utilsService.getTime();

      Object.keys(data).forEach((key) => {
        if (typeof data[key] === 'string') {
          const value = data[key];
          const dateRegex = /^\d{2}-\d{2}-\d{4}$/;

          if (dateRegex.test(value)) {
            data[key] = formatDateToSQL(value);
          }
        }
      });

      const headerData = {
        nobukti: data.nobukti,
        tglbukti: data.tglbukti,
        schedule_id: data.schedule_id,
        modifiedby: data.modifiedby,
        updated_at,
      };

      const existingData = await trx(this.tableName).where('id', id).first();
      const hasChanges = this.utilsService.hasChanges(headerData, existingData);

      if (hasChanges) {
        const updated = await trx(this.tableName)
          .where('id', id)
          .update(headerData)
          .returning('*');
        updatedData = updated[0];
      }

      if (data.details && data.details.length > 0) {
        const shippingdetail = data.details.map((detail: any) => {
          // Susun payload untuk rincian, tidak langsung set rincian mentah
          let rincianPayload: any[] = [];
          if (
            Array.isArray(detail.detailsrincian) &&
            detail.detailsrincian.length > 0
          ) {
            rincianPayload = detail.detailsrincian.map((rincian: any) => ({
              id: rincian.id || 0,
              nobukti: headerData.nobukti,
              shippinginstructiondetail_id: detail.id || 0,
              shippinginstructiondetail_nobukti:
                detail.shippinginstructiondetail_nobukti || '',
              orderanmuatan_nobukti: rincian.orderanmuatan_nobukti,
              comodity: rincian.comodity,
              keterangan: rincian.keterangan,
              info: rincian.info,
              modifiedby: headerData.modifiedby,
              updated_at: headerData.updated_at,
            }));
          }

          return {
            id: detail.id || 0,
            orderan_id: detail.orderan_id || 0,
            nobukti: headerData.nobukti,
            shippinginstructiondetail_nobukti:
              detail.shippinginstructiondetail_nobukti || '',
            tglbukti: headerData.tglbukti,
            shippinginstruction_id: id,
            asalpelabuhan: detail.asalpelabuhan,
            keterangan: detail.keterangan,
            consignee: detail.consignee,
            shipper: detail.shipper,
            comodity: detail.comodity,
            notifyparty: detail.notifyparty,
            totalgw: detail.totalgw,
            emkl_id: detail.emkl_id,
            containerpelayaran_id: detail.containerpelayaran_id,
            tujuankapal_id: detail.tujuankapal_id,
            daftarbl_id: detail.daftarbl_id,
            info: detail.info,
            modifiedby: headerData.modifiedby,
            updated_at: headerData.updated_at,
            detailsrincian: rincianPayload,
          };
        });

        await this.shippingInstructionDetailService.create(
          shippingdetail,
          id,
          trx,
        );
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: `EDIT SHIPPING INSTRUCTION HEADER`,
          idtrans: updatedData.id,
          nobuktitrans: updatedData.id,
          aksi: 'ADD',
          datajson: JSON.stringify([updatedData]),
          modifiedby: updatedData.modifiedby,
        },
        trx,
      );

      // Lihat catatan yang sama di create(): posisi dihitung lewat COUNT,
      // bukan dengan menarik seluruh hasil filter ke memori.
      const { itemIndex, pageNumber, fetchedPages, pagedData } =
        await this.resolveGridPosition(trx, updatedData.id, data);

      return {
        updatedData,
        itemIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      console.error(
        'Error process approval update shipping instruction in service:',
        error.message,
      );
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error process approval update shipping instruction in service',
      );
    }
  }

  async delete(id: string, trx: any, modifiedby: any) {
    try {
      // `lockAndDestroy` memulangkan `true` kalau barisnya tidak ada, bukan
      // error — tanpa cek ini DELETE id asing dijawab 200 "berhasil".
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException(
          'DATA SHIPPING INSTRUCTION TIDAK DITEMUKAN.',
        );
      }

      const validasi: any = await this.checkValidasi(
        'DELETE',
        id,
        modifiedby,
        trx,
      );
      if (validasi?.status === 'failed') {
        throw new BadRequestException(validasi.message);
      }

      const checkDataDetail = await trx('shippinginstructiondetail')
        .select('id')
        .where('shippinginstruction_id', id);
      if (checkDataDetail && checkDataDetail.length > 0) {
        for (const detail of checkDataDetail) {
          const checkDataRincian = await trx('shippinginstructiondetailrincian')
            .select('id')
            .where('shippinginstructiondetail_id', detail.id);

          if (checkDataRincian.length > 0) {
            for (const rincian of checkDataRincian) {
              await this.shippingInstructionDetailRincianService.delete(
                rincian.id,
                trx,
                modifiedby,
              );
            }
          }
          await this.shippingInstructionDetailService.delete(
            detail.id,
            trx,
            modifiedby,
          );
        }
      }

      const deletedData = await this.utilsService.lockAndDestroy(
        id,
        this.tableName,
        'id',
        trx,
      );

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE SHIPPING INSTRUCTION HEADER',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'DELETE',
          datajson: JSON.stringify(deletedData),
          modifiedby: modifiedby.toUpperCase(),
        },
        trx,
      );

      return { status: 200, message: 'Data deleted successfully', deletedData };
    } catch (error) {
      console.log('Error deleting data:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException('Failed to delete data');
    }
  }

  async checkValidasi(aksi: string, value: any, editedby: any, trx: any) {
    try {
      if (aksi === 'EDIT') {
        const forceEdit = await this.locksService.forceEdit(
          this.tableName,
          value,
          editedby,
          trx,
        );

        return forceEdit;
      } else if (aksi === 'DELETE') {
        // nobukti SI dipakai blheader lewat FK
        // FK_blheader_shippinginstruction_nobukti_shippinginstructionhead.
        // Tanpa penjagaan ini DELETE-nya ditolak Postgres (23503) dan user
        // cuma melihat 500 'Failed to delete data' tanpa tahu sebabnya.
        const data = await trx(this.tableName)
          .select('nobukti')
          .where('id', value)
          .first();

        if (!data?.nobukti) {
          return {
            status: 'success',
            message: 'Data aman untuk dihapus.',
          };
        }

        return await this.globalService.checkUsed(
          'blheader',
          'shippinginstruction_nobukti',
          data.nobukti,
          trx,
        );
      }
    } catch (error) {
      console.error('Error di checkValidasi:', error);
      throw new InternalServerErrorException('Failed to check validation');
    }
  }

  // async exportToExcel(data: any, idHeader: any) {
  //   const dataHeader = data.data.header[0]
  //   const dataDetail = data.data.detail
  //   const workbook = new Workbook();
  //   const worksheet = workbook.addWorksheet('Data Export');
  //   console.log('SERVICE HEADER EXPORT', data);
  //   console.log('dataHeader', dataHeader);

  //   const memoExpr = '(CASE WHEN memo IS JSON THEN memo::jsonb END)';
  //   const getCabang = await dbMssql('parameter')
  //   .select(
  //     'id',
  //     'grp',
  //     dbMssql.raw(`JSON_VALUE(${memoExpr}, '$.CABANG') AS cabang`),
  //     dbMssql.raw(`JSON_VALUE(${memoExpr}, '$.CABANG_ID') AS cabang_id`),
  //   )
  //   .where('grp', 'CABANG')
  //   .first();

  //   const pelabuhan = await dbMssql('cabang')
  //   .select(
  //     'id',
  //     'pelabuhan'
  //   )
  //   .where('id', getCabang.cabang_id)
  //   .first();

  //   worksheet.mergeCells('A1:F1');
  //   worksheet.mergeCells('A2:F2');
  //   worksheet.mergeCells('A3:F3');
  //   worksheet.getCell('A1').value = 'EKSPEDISI MUATAN KAPAL LAUT';
  //   worksheet.getCell('A2').value = 'PT. TRANSPORINDO AGUNG SEJAHTERA';
  //   worksheet.getCell('A3').value = `${getCabang.cabang} - ${pelabuhan.pelabuhan}`;

  //   ['A1', 'A2', 'A3'].forEach((cellKey, i) => {
  //     worksheet.getCell(cellKey).alignment = {
  //       horizontal: 'center',
  //       vertical: 'middle',
  //     };
  //     worksheet.getCell(cellKey).font = {
  //       name: 'Tahoma',
  //       size: i === 0 ? 14 : 10,
  //       bold: true,
  //     };
  //   });

  //   worksheet.getCell('B5').value = 'NO. BUKTI :';
  //   worksheet.getCell('B6').value = 'TGL BUKTI :';
  //   worksheet.getCell('B7').value = 'KETERANGAN :';
  //   worksheet.getCell('C5').value = data.nobukti;
  //   worksheet.getCell('C6').value = data.tglbukti;
  //   worksheet.getCell('C7').value = data.keterangan;
  //   worksheet.getCell('C6').numFmt = 'dd-mm-yyyy';
  //   worksheet.getCell('C6').alignment = { horizontal: 'left' };

  //   // Mendefinisikan header kolom
  //   const headers = [
  //     'NO.',
  //     'PELAYARAN',
  //     'KAPAL',
  //     'TUJUAN KAPAL',
  //     'TGL BERANGKAT',
  //     'TGL TIBA',
  //     'ETB',
  //     'ETA',
  //     'ETD',
  //     'VOY BERANGKAT',
  //     'VOY TIBA',
  //     'CLOSING',
  //     'ETA TUJUAN',
  //     'ETD TUJUAN',
  //     'KETERANGAN',
  //   ];

  //   headers.forEach((header, index) => {
  //     const cell = worksheet.getCell(9, index + 1);
  //     cell.value = header;
  //     cell.fill = {
  //       type: 'pattern',
  //       pattern: 'solid',
  //       fgColor: { argb: 'FFFF00' },
  //     };
  //     cell.font = { bold: true, name: 'Tahoma', size: 10 };
  //     cell.alignment = {
  //       horizontal: 'center',
  //       vertical: 'middle',
  //     };

  //     cell.border = {
  //       top: { style: 'thin' },
  //       left: { style: 'thin' },
  //       bottom: { style: 'thin' },
  //       right: { style: 'thin' },
  //     };
  //   });

  //   data.data.forEach((row, rowIndex) => {
  //     const currentRow = rowIndex + 10;
  //     const rowValues = [
  //       rowIndex + 1,
  //       row.pelayaran_nama,
  //       row.kapal_nama,
  //       row.tujuankapal_nama,
  //       row.tglberangkat,
  //       row.tgltiba,
  //       row.etb,
  //       row.eta,
  //       row.etd,
  //       row.voyberangkat,
  //       row.voytiba,
  //       row.closing,
  //       row.etatujuan,
  //       row.etdtujuan,
  //       row.keterangan,
  //     ];

  //     rowValues.forEach((value, colIndex) => {
  //       const cell = worksheet.getCell(currentRow, colIndex + 1);

  //       cell.value = value ?? '';
  //       cell.font = { name: 'Tahoma', size: 10 };
  //       cell.alignment = {
  //         horizontal: colIndex === 0 ? 'right' : 'left',
  //         vertical: 'middle',
  //       };
  //       cell.border = {
  //         top: { style: 'thin' },
  //         left: { style: 'thin' },
  //         bottom: { style: 'thin' },
  //         right: { style: 'thin' },
  //       };
  //     });
  //   });

  //   worksheet.columns
  //     .filter((c): c is Column => !!c)
  //     .forEach((col) => {
  //       let maxLength = 0;
  //       col.eachCell({ includeEmpty: true }, (cell) => {
  //         const cellValue = cell.value ? cell.value.toString() : '';
  //         maxLength = Math.max(maxLength, cellValue.length);
  //       });
  //       col.width = maxLength + 2;
  //     });

  //   worksheet.getColumn(1).width = 6;

  //   const tempDir = path.resolve(process.cwd(), 'tmp');
  //   if (!fs.existsSync(tempDir)) {
  //     fs.mkdirSync(tempDir, { recursive: true });
  //   }

  //   const tempFilePath = path.resolve(
  //     tempDir,
  //     `laporan_schedule_${Date.now()}.xlsx`,
  //   );
  //   await workbook.xlsx.writeFile(tempFilePath);

  //   return tempFilePath;
  // }

  private readonly EXPORT_COLUMNS = [
    'u.nobukti',
    'u.voyberangkat',
    'u.pelayaran_nama',
    'u.kapal_nama',
    'u.tujuankapal_nama',
    'u.modifiedby',
  ];

  buildExportQuery(
    {
      search,
      filters,
      sort,
    }: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    db: any,
  ) {
    const sortBy = sort?.sortBy || 'nobukti';
    const sortDirection =
      sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

    const query = db(`${this.viewName} as u`)
      .select([
        ...this.EXPORT_COLUMNS,
        db.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
        db.raw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') as tglberangkat"),
        db.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        db.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      ])
      .modify((qb: any) => this.applyDateRange(qb, filters))
      .modify((qb: any) => this.applyFilters(qb, filters, search));

    if (sortBy === 'pelayaran_text') {
      query.orderBy('u.pelayaran_nama', sortDirection);
    } else if (sortBy === 'kapal_text') {
      query.orderBy('u.kapal_nama', sortDirection);
    } else if (sortBy === 'tujuankapal_text') {
      query.orderBy('u.tujuankapal_nama', sortDirection);
    } else {
      query.orderBy(`u.${sortBy}`, sortDirection);
    }

    return query;
  }

  private applyDateRange(
    qb: any,
    filters: Record<string, any> | undefined,
  ): void {
    if (!filters?.tglDari || !filters?.tglSampai) return;

    qb.whereBetween('u.tglbukti', [
      formatDateToSQL(String(filters.tglDari)),
      formatDateToSQL(String(filters.tglSampai)),
    ]);
  }

  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: any,
  ): Promise<number> {
    const result = await db(`${this.viewName} as u`)
      .count('u.id as total')
      .modify((qb: any) => this.applyDateRange(qb, filters))
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .first();

    return Number(result?.total ?? 0);
  }

  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN SHIPPING INSTRUCTION',
      'Data Export',
    ],
    headers: [
      'NO.',
      'NO BUKTI',
      'TGL BUKTI',
      'VOY BERANGKAT',
      'PELAYARAN',
      'KAPAL',
      'TGL BERANGKAT',
      'TUJUAN KAPAL',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [5, 25, 15, 20, 25, 25, 15, 25, 20, 22, 22],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nobukti,
      row.tglbukti,
      row.voyberangkat,
      row.pelayaran_nama,
      row.kapal_nama,
      row.tglberangkat,
      row.tujuankapal_nama,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  /**
   * Dataset cetakan LaporanShippingInstruction.mrt: header (`data`), satu
   * baris per rincian (`detail`), dan rincian mentah (`detail_rincian`).
   * Perakitannya dulu ada di controller; dipindah ke service supaya sama
   * dengan BlHeaderService.loadReportData dan bisa diuji tanpa HTTP.
   */
  async loadReportData(
    id: string,
    {
      username,
      judullaporan,
      cabang,
      pelabuhan,
    }: {
      username: string;
      judullaporan?: string;
      cabang?: string;
      pelabuhan?: string;
    },
    trx: any,
  ): Promise<Record<string, any[]>> {
    const result = await this.findOne(id, trx);

    const header = Array.isArray(result?.data?.header)
      ? result.data.header
      : [];
    const detail = Array.isArray(result?.data?.detail)
      ? result.data.detail
      : [];

    if (!header.length) {
      return { data: [], detail: [], detail_rincian: [] };
    }

    // relationId: kunci yang dipakai template .mrt untuk menyambungkan
    // detail_rincian ke detail induknya.
    const rincianRows: any[] = [];
    for (const item of detail) {
      for (const rincian of item.rincian ?? []) {
        rincianRows.push({ ...rincian, relationId: item.id });
      }
    }

    // Satu baris per rincian, kolom detail induknya ikut diulang — bentuk
    // yang sama dengan yang dipakai template .mrt. Detail tanpa rincian
    // tetap ikut satu baris supaya tidak hilang dari cetakan.
    const detailRows = detail.flatMap((item: any) => {
      const milik = rincianRows.filter((r) => r.relationId === item.id);
      if (!milik.length) return [item];

      return milik.map((rincian: any) => ({
        ...item,
        rincian_id: rincian.id,
        rincian_comodity: rincian.comodity,
        rincian_keterangan: rincian.keterangan,
        rincian_nocontainer: rincian.nocontainer,
        rincian_noseal: rincian.noseal,
        rincian_orderan_muatan: rincian.orderanmuatan_nobukti,
        rincian_shipper_nama: rincian.shipper_nama,
        rincian_shippinginstructiondetail_id:
          rincian.shippinginstructiondetail_id,
        rincian_shippinginstructiondetail_nobukti:
          rincian.shippinginstructiondetail_nobukti,
      }));
    });

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    // Kolom tambahan di bawah dipakai header template .mrt.
    return {
      data: header.map((row: any) => ({
        ...row,
        judullaporan: judullaporan ?? 'PT. TRANSPORINDO AGUNG SEJAHTERA',
        usercetak: username,
        tglcetak,
        judul: 'EKSPEDISI MUATAN KAPAL LAUT',
        judul2: 'SHIPPING INSTRUCTION',
        cabang,
        pelabuhan,
      })),
      detail: detailRows,
      detail_rincian: rincianRows,
    };
  }

  async exportToExcel(data: any, id: any) {
    const workbook = new Workbook();

    const header = data.data.header[0];
    const details = data.data.detail || [];

    const memoExpr = '(CASE WHEN memo IS JSON THEN memo::jsonb END)';
    const getCabang = await dbMssql('parameter')
      .select(
        'id',
        'grp',
        dbMssql.raw(`JSON_VALUE(${memoExpr}, '$.CABANG') AS cabang`),
        dbMssql.raw(`JSON_VALUE(${memoExpr}, '$.CABANG_ID') AS cabang_id`),
      )
      .where('grp', 'CABANG')
      .first();

    const pelabuhan = await dbMssql('cabang')
      .select('id', 'pelabuhan')
      .where('id', getCabang.cabang_id)
      .first();

    // === Loop detail per sheet ===
    for (const [index, detail] of details.entries()) {
      // nama sheet berdasarkan no bukti (max 31 karakter biar aman)
      const sheetName = `ShippingInstruction_${index + 1}`.substring(0, 31);
      const worksheet = workbook.addWorksheet(sheetName);

      let currentRow = 2; // mulai dari A2

      // === HEADER UTAMA ===
      worksheet.mergeCells(`A${currentRow}:K${currentRow}`);
      worksheet.getCell(`A${currentRow}`).value = 'EKSPEDISI MUATAN KAPAL LAUT';
      worksheet.getCell(`A${currentRow}`).alignment = { horizontal: 'center' };
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 12,
        name: 'Tahoma',
      };
      currentRow++;

      worksheet.mergeCells(`A${currentRow}:K${currentRow}`);
      worksheet.getCell(`A${currentRow}`).value =
        'PT. TRANSPORINDO AGUNG SEJAHTERA';
      worksheet.getCell(`A${currentRow}`).alignment = { horizontal: 'center' };
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 10,
        name: 'Tahoma',
      };
      currentRow++;

      worksheet.mergeCells(`A${currentRow}:K${currentRow}`);
      worksheet.getCell(`A${currentRow}`).value =
        `${getCabang.cabang} - ${pelabuhan.pelabuhan}`;
      worksheet.getCell(`A${currentRow}`).alignment = { horizontal: 'center' };
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 10,
        name: 'Tahoma',
      };
      currentRow += 2;

      worksheet.getCell(`L${currentRow}`).value = new Date().toLocaleString(
        'id-ID',
      );
      worksheet.getCell(`L${currentRow}`).font = { size: 8, name: 'Tahoma' };
      worksheet.getCell(`L${currentRow}`).alignment = { horizontal: 'right' };
      currentRow += 2;

      // === TITLE SHIPPING INSTRUCTION ===
      worksheet.mergeCells(`A${currentRow}:K${currentRow}`);
      worksheet.getCell(`A${currentRow}`).value = 'SHIPPING INSTRUCTION';
      worksheet.getCell(`A${currentRow}`).alignment = { horizontal: 'center' };
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 11,
        name: 'Tahoma',
      };
      currentRow++;

      worksheet.mergeCells(`A${currentRow}:K${currentRow}`);
      worksheet.getCell(`A${currentRow}`).value =
        detail.shippinginstructiondetail_nobukti || '';
      worksheet.getCell(`A${currentRow}`).alignment = { horizontal: 'center' };
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 10,
        name: 'Tahoma',
      };
      currentRow += 2;

      // === INFO UTAMA ===
      const infoRows = [
        ['SHIPPER', detail.shipper || ''],
        ['NOTIFY PARTY', detail.notifyparty || ''],
        ['CONSIGNEE', detail.consignee || ''],
        ['FEEDER', header.kapal_nama || ''],
        ['COMMODITY', detail.comodity || ''],
      ];

      infoRows.forEach(([label, val]) => {
        worksheet.getCell(`A${currentRow}`).value = label;
        worksheet.getCell(`A${currentRow}`).font = {
          bold: true,
          size: 10,
          name: 'Tahoma',
        };
        worksheet.getCell(`C${currentRow}`).value = val;
        worksheet.getCell(`C${currentRow}`).font = { size: 10, name: 'Tahoma' };
        currentRow++;
      });

      currentRow += 2;

      // === NO COUNT / SEAL ===
      worksheet.getCell(`A${currentRow}`).value = 'NO COUNT / SEAL';
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 10,
        name: 'Tahoma',
      };
      currentRow++;

      const rincian = detail.rincian || [];
      rincian.forEach((r, i) => {
        const values = [
          i + 1,
          r.orderanmuatan_nobukti || '',
          `${r.nocontainer} / ${r.noseal}` || '',
          header.tglberangkat || '',
          r.comodity || '',
          r.keterangan || '',
        ];
        values.forEach((v, idx) => {
          const cell = worksheet.getCell(currentRow, 1 + idx);
          cell.value = v;
          cell.font = { size: 9, name: 'Tahoma' };
          cell.border = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' },
          };
        });
        currentRow++;
      });

      // === PORTS ===
      worksheet.getCell(`A${currentRow}`).value = 'PORT OF LOADING';
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 10,
        name: 'Tahoma',
      };
      worksheet.getCell(`C${currentRow}`).value = 'TANJUNG PERAK';
      worksheet.getCell(`C${currentRow}`).font = { size: 10, name: 'Tahoma' };
      currentRow++;

      worksheet.getCell(`A${currentRow}`).value = 'PORT OF DESTINATION';
      worksheet.getCell(`A${currentRow}`).font = {
        bold: true,
        size: 10,
        name: 'Tahoma',
      };
      worksheet.getCell(`C${currentRow}`).value = detail.tujuankapal_nama || '';
      worksheet.getCell(`C${currentRow}`).font = { size: 10, name: 'Tahoma' };
      currentRow += 2;

      // === NOTE ===
      worksheet.mergeCells(`A${currentRow}:K${currentRow + 1}`);
      worksheet.getCell(`A${currentRow}`).value =
        'Note: Perhatianya agar muatan kami dipastikan sesuai data container yg telah dikirim pada Shipping Instruction, bila terdapat container lain yg dikirim tidak sesuai data Shipping Instruction, maka kami anggap yang tertera dalam data container tersebut menjadi tanggung jawab Shipping Line.';
      worksheet.getCell(`A${currentRow}`).alignment = { wrapText: true };
      worksheet.getCell(`A${currentRow}`).font = { size: 9, name: 'Tahoma' };

      worksheet.getColumn(1).width = 6;
      worksheet.getColumn(2).width = 15;
      worksheet.getColumn(3).width = 15;
      worksheet.getColumn(4).width = 15;
      worksheet.getColumn(5).width = 15;
    }

    // === SAVE FILE ===
    const tempDir = path.resolve(process.cwd(), 'tmp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

    const tempFilePath = path.resolve(
      tempDir,
      `shipping_instruction_${Date.now()}.xlsx`,
    );

    await workbook.xlsx.writeFile(tempFilePath);
    return tempFilePath;
  }
}
