import * as fs from 'fs';
import * as path from 'path';
import { Column, Workbook } from 'exceljs';
import { LocksService } from '../locks/locks.service';
import { GlobalService } from '../global/global.service';
import { RedisService } from 'src/common/redis/redis.service';
import { BlDetailService } from '../bl-detail/bl-detail.service';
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
import { BlDetailRincianService } from '../bl-detail-rincian/bl-detail-rincian.service';
import {
  Injectable,
  InternalServerErrorException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { BlDetailRincianBiayaService } from '../bl-detail-rincian-biaya/bl-detail-rincian-biaya.service';

@Injectable()
export class BlHeaderService {
  private readonly tableName: string = 'blheader';
  // Baca lewat view, tulis lewat tabel base (lihat create-vbl-pg.sql).
  private readonly viewName: string = 'vblheader';

  constructor(
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly globalService: GlobalService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
    private readonly blDetailService: BlDetailService,
    private readonly blDetailRincianService: BlDetailRincianService,
    private readonly blDetailRincianBiayaService: BlDetailRincianBiayaService,
  ) {}

  async create(data: any, trx: any) {
    try {
      // Hanya format tanggal DD-MM-YYYY. TIDAK blanket-uppercase: schedule_id
      // (FK), id, status*, dan *_nobukti adalah UUID/kunci bertipe text
      // (case-sensitive) yang rusak bila di-uppercase; header ini tak punya
      // kolom teks manusiawi untuk di-uppercase.
      Object.keys(data).forEach((key) => {
        if (typeof data[key] === 'string') {
          const value = data[key];
          const dateRegex = /^\d{2}-\d{2}-\d{4}$/;

          if (dateRegex.test(value)) {
            data[key] = formatDateToSQL(value);
          }
        }
      });

      const updated_at = this.utilsService.getTime();
      const created_at = this.utilsService.getTime();

      const getFormatBlHeader = await trx('parameter')
        .select('id', 'grp', 'subgrp')
        .where('grp', 'NOMOR BL')
        .where('kelompok', 'BL')
        .first();

      const nomorBukti = await this.runningNumberService.generateRunningNumber(
        trx,
        getFormatBlHeader.grp,
        getFormatBlHeader.subgrp,
        this.tableName,
        data.tglbukti,
      );

      const headerData = {
        nobukti: nomorBukti,
        tglbukti: data.tglbukti,
        schedule_id: data.schedule_id,
        statusformat: getFormatBlHeader.id,
        tglberangkat: data.tglberangkat,
        shippinginstruction_nobukti: data.shippinginstruction_nobukti,
        modifiedby: data.modifiedby,
        created_at,
        updated_at,
      };

      const insertedItems = await trx(this.tableName)
        .insert(await withUuidV7(trx, headerData))
        .returning('*');
      const newItem = insertedItems[0];

      if (data.details && data.details.length > 0) {
        const bldetail = data.details.map((detail: any) => {
          // Susun payload untuk rincian, tidak langsung set rincian mentah
          let rincianPayload: any[] = [];
          if (
            Array.isArray(detail.detailsrincian) &&
            detail.detailsrincian.length > 0
          ) {
            rincianPayload = detail.detailsrincian.map((rincian: any) => {
              let rincianBiaya = [];
              if (
                Array.isArray(rincian.rincianbiaya) &&
                rincian.rincianbiaya.length > 0
              ) {
                rincianBiaya = rincian.rincianbiaya.map((rBiaya: any) => ({
                  id: '0',
                  nobukti: newItem.nobukti,
                  bldetail_id: detail.bldetail_id || 0,
                  bldetail_nobukti: detail.bl_nobukti || '',
                  orderanmuatan_nobukti: rBiaya.orderanmuatan_nobukti,
                  nominal: rBiaya.nominal,
                  biayaemkl_id: rBiaya.biayaemkl_id,
                  info: rincian.info,
                  modifiedby: headerData.modifiedby,
                  created_at: headerData.created_at,
                  updated_at: headerData.updated_at,
                }));
              }

              return {
                id: '0',
                nobukti: newItem.nobukti,
                bldetail_id: detail.bldetail_id || 0,
                bldetail_nobukti: detail.bl_nobukti || '',
                orderanmuatan_nobukti: rincian.orderanmuatan_nobukti || '',
                keterangan: rincian.keterangan || '',
                info: rincian.info || null,
                modifiedby: headerData.modifiedby,
                created_at: headerData.created_at,
                updated_at: headerData.updated_at,
                rincianbiaya: rincianBiaya,
              };
            });
          }

          return {
            id: '0',
            nobukti: newItem.nobukti,
            bl_nobukti: detail.bl_nobukti || '',
            bl_id: newItem.id,
            keterangan: detail.keterangan || '',
            noblconecting: detail.noblconecting || '',
            shippinginstructiondetail_nobukti:
              detail.shippinginstructiondetail_nobukti || '',
            info: detail.info,
            modifiedby: headerData.modifiedby,
            created_at: headerData.created_at,
            updated_at: headerData.updated_at,
            detailsrincian: rincianPayload,
          };
        });

        await this.blDetailService.create(bldetail, newItem.id, trx);
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: `ADD BL HEADER`,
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
        'Error process approval creating bl header in service:',
        error.message,
      );
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error process approval creating bl header in service',
      );
    }
  }

  // ─── Session context ───────────────────────────────────────────────────────

  private async setSessionContext(
    trx: any,
    filters: Record<string, any> | undefined,
  ): Promise<void> {
    // Tiap batas berdiri SENDIRI. Versi sebelumnya baru mengisi GUC kalau
    // tglDari DAN tglSampai dua-duanya ada (punyaPeriode), sehingga periode
    // separuh terbuka diam-diam berubah jadi "tanpa filter" — di tabel besar itu
    // berarti grid menghitung dan menyortir seluruh tabel. Sisi view-nya
    // diperbaiki bersamaan di create-vbl-pg.sql.
    const tglDari = filters?.tglDari
      ? String(formatDateToSQL(String(filters.tglDari)))
      : '';
    const tglSampai = filters?.tglSampai
      ? String(formatDateToSQL(String(filters.tglSampai)))
      : '';

    await trx.raw(
      `SELECT set_config('tas.bl_tgldari', ?, true),
              set_config('tas.bl_tglsampai', ?, true)`,
      [tglDari, tglSampai],
    );
  }

  // ─── Query dasar ───────────────────────────────────────────────────────────

  private baseQuery(trx: any) {
    return trx(`${this.viewName} as u`);
  }

  private selectColumns(trx: any) {
    return [
      'u.id',
      'u.nobukti',
      trx.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
      'u.schedule_id',
      trx.raw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') as tglberangkat"),
      'u.shippinginstruction_nobukti',
      'u.modifiedby',
      trx.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      trx.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      'u.voyberangkat',
      'u.pelayaran_id',
      'u.pelayaran_nama',
      'u.kapal_id',
      'u.kapal_nama',
      'u.tujuankapal_id',
      'u.tujuankapal_nama',
    ];
  }

  private applyFilters(
    qb: any,
    filters: Record<string, any> | undefined,
    search?: string,
  ): void {
    // tglDari/tglSampai sudah jadi predikat di dalam view lewat session
    // context — kalau ikut di-AND-kan di sini, nilainya (mis. '01-08-2026')
    // akan dicocokkan ke kolom bernama sama yang tidak ada.
    const excludeSearchKeys = ['tglDari', 'tglSampai'];
    const searchFields = Object.keys(filters || {}).filter(
      (k) => !excludeSearchKeys.includes(k),
    );

    if (search && searchFields.length > 0) {
      const sanitized = escapeLike(String(search).trim());
      qb.where((inner: any) => {
        searchFields.forEach((field) => {
          if (field === 'tglbukti' || field === 'tglberangkat') {
            inner.orWhereRaw(`TO_CHAR(u.${field}, 'DD-MM-YYYY') ilike ?`, [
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
      if (key === 'tglbukti' || key === 'tglberangkat') {
        qb.andWhereRaw(`TO_CHAR(u.${key}, 'DD-MM-YYYY') ilike ?`, [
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

  private resolveSortColumn(sortBy: string): string {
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
   * Pemanggil WAJIB sudah memanggil setSessionContext di transaksi yang sama,
   * karena hitungan ini membaca view.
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

      await this.setSessionContext(trx, filters);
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
      console.error(
        `Simpan bl header ${id} berhasil, tetapi posisi grid pasca-simpan gagal dihitung:`,
        error?.message,
      );
      return { itemIndex: 0, pageNumber: 1, fetchedPages: [1], pagedData: {} };
    }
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
      const safeFilters = filters || {};

      await this.setSessionContext(trx, safeFilters);

      const countResult = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb: any) => this.applyFilters(qb, safeFilters, search))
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
      query.modify((qb: any) => this.applyFilters(qb, safeFilters, search));

      const orderCol = this.resolveSortColumn(sortBy);
      query.orderBy(orderCol, sortDirection);
      // Tiebreaker: tanpa urutan total, offset/limit bisa memulangkan baris
      // yang sama di dua halaman berbeda saat grid menggeser window.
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
      console.error('Error to findAll Bl Header', error);
      throw new InternalServerErrorException('Failed to fetch data');
    }
  }

  async findOne(id: string, trx: any) {
    try {
      const query = trx(`${this.tableName} as u`)
        .select([
          'u.id',
          'u.nobukti',
          trx.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
          trx.raw("TO_CHAR(u.tglberangkat, 'DD-MM-YYYY') as tglberangkat"),
          'u.shippinginstruction_nobukti',
          'u.schedule_id',
          'rincian.orderanmuatan_nobukti',
          'rincian.bldetail_nobukti',
          'orderan.nocontainer',
          'orderan.noseal',
        ])
        .leftJoin('bldetailrincian as rincian', 'u.nobukti', 'rincian.nobukti')
        .leftJoin(
          'orderanmuatan as orderan',
          'rincian.orderanmuatan_nobukti',
          'orderan.nobukti',
        )
        .where('u.id', id);

      const data = await query;

      return {
        data: data,
      };
    } catch (error) {
      console.error('Error fetching data bl header by id:', error);
      throw new Error('Failed to fetch data bl header by id');
    }
  }

  // ─── Export Excel (background job) ─────────────────────────────────────────

  private readonly EXPORT_COLUMNS = [
    'u.nobukti',
    'u.shippinginstruction_nobukti',
    'u.voyberangkat',
    'u.pelayaran_nama',
    'u.kapal_nama',
    'u.tujuankapal_nama',
    'u.modifiedby',
  ];

  private applyExportDateRange(
    qb: any,
    filters: Record<string, any> | undefined,
  ): void {
    if (!filters?.tglDari || !filters?.tglSampai) return;

    qb.whereBetween('u.tglbukti', [
      formatDateToSQL(String(filters.tglDari)),
      formatDateToSQL(String(filters.tglSampai)),
    ]);
  }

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
      .modify((qb: any) => this.applyExportDateRange(qb, filters))
      .modify((qb: any) => this.applyFilters(qb, filters, search));

    const orderCol = this.resolveSortColumn(sortBy);
    query.orderBy(orderCol, sortDirection);
    if (orderCol !== 'u.id') {
      query.orderBy('u.id', 'asc');
    }

    return query;
  }

  async countExportRows(
    { search, filters }: Pick<FindAllParams, 'search' | 'filters'>,
    db: any,
  ): Promise<number> {
    const result = await db(`${this.viewName} as u`)
      .count('u.id as total')
      .modify((qb: any) => this.applyExportDateRange(qb, filters))
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .first();

    return Number(result?.total ?? 0);
  }

  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN BL',
      'Data Export',
    ],
    headers: [
      'NO.',
      'NO BUKTI',
      'TGL BUKTI',
      'NO BUKTI SI',
      'VOY BERANGKAT',
      'PELAYARAN',
      'KAPAL',
      'TGL BERANGKAT',
      'TUJUAN KAPAL',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [5, 25, 15, 30, 20, 25, 25, 15, 25, 20, 22, 22],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nobukti,
      row.tglbukti,
      row.shippinginstruction_nobukti,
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

  async update(id: string, data: any, trx: any) {
    try {
      let updatedData;
      const updated_at = this.utilsService.getTime();

      // Hanya format tanggal DD-MM-YYYY. TIDAK blanket-uppercase: schedule_id
      // (FK), id, status*, dan *_nobukti adalah UUID/kunci bertipe text
      // (case-sensitive) yang rusak bila di-uppercase; header ini tak punya
      // kolom teks manusiawi untuk di-uppercase.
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
        tglberangkat: data.tglberangkat,
        shippinginstruction_nobukti: data.shippinginstruction_nobukti,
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
        const bldetail = data.details.map((detail: any) => {
          // Susun payload untuk rincian, tidak langsung set rincian mentah
          let rincianPayload: any[] = [];
          if (
            Array.isArray(detail.detailsrincian) &&
            detail.detailsrincian.length > 0
          ) {
            rincianPayload = detail.detailsrincian.map((rincian: any) => {
              let rincianBiaya = [];

              if (
                Array.isArray(rincian.rincianbiaya) &&
                rincian.rincianbiaya.length > 0
              ) {
                rincianBiaya = rincian.rincianbiaya.map((rBiaya: any) => ({
                  id: rBiaya.id,
                  nobukti: rBiaya.nobukti || updatedData.nobukti,
                  bldetail_id: rBiaya.bldetail_id || detail.bldetail_id,
                  bldetail_nobukti:
                    rBiaya.bldetail_nobukti || detail.bl_nobukti,
                  orderanmuatan_nobukti: rBiaya.orderanmuatan_nobukti,
                  nominal: rBiaya.nominal,
                  biayaemkl_id: rBiaya.biayaemkl_id,
                  info: rincian.info,
                  modifiedby: updatedData.modifiedby,
                  created_at: updatedData.created_at,
                  updated_at: updatedData.updated_at,
                }));
              }

              return {
                id: rincian.id,
                nobukti: rincian.nobukti || updatedData.nobukti,
                bldetail_id: rincian.bldetail_id || detail.bldetail_id,
                bldetail_nobukti: rincian.bldetail_nobukti || detail.bl_nobukti,
                orderanmuatan_nobukti: rincian.orderanmuatan_nobukti,
                keterangan: rincian.keterangan || '',
                info: rincian.info || null,
                modifiedby: updatedData.modifiedby,
                created_at: updatedData.created_at,
                updated_at: updatedData.updated_at,
                rincianbiaya: rincianBiaya,
              };
            });
          }

          return {
            id: detail.id || 0,
            nobukti: updatedData.nobukti,
            bl_nobukti: detail.bl_nobukti || '',
            bl_id: detail.bl_id || updatedData.id,
            keterangan: detail.keterangan || '',
            noblconecting: detail.noblconecting || '',
            shippinginstructiondetail_nobukti:
              detail.shippinginstructiondetail_nobukti || '',
            info: detail.info,
            modifiedby: updatedData.modifiedby,
            created_at: updatedData.created_at,
            updated_at: updatedData.updated_at,
            detailsrincian: rincianPayload,
          };
        });

        await this.blDetailService.create(bldetail, id, trx);
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: `EDIT BL HEADER`,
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
        'Error process update bl header in service:',
        error.message,
      );
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error process update bl header in service',
      );
    }
  }

  async delete(id: string, trx: any, modifiedby: any) {
    try {
      // lockAndDestroy memulangkan `true` (bukan error) saat baris tidak ada,
      // sehingga tanpa cek ini DELETE id ngawur balas 200 "deleted" padahal
      // tidak ada yang terhapus.
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException('DATA BL TIDAK DITEMUKAN.');
      }

      const checkDataDetail = await trx('bldetail')
        .select('id')
        .where('bl_id', id);

      if (checkDataDetail && checkDataDetail.length > 0) {
        for (const detail of checkDataDetail) {
          const checkDataRincian = await trx('bldetailrincian')
            .select('id')
            .where('bldetail_id', detail.id);

          const checkDataRincianBiaya = await trx('bldetailrincianbiaya')
            .select('id')
            .where('bldetail_id', detail.id);

          if (checkDataRincian.length > 0) {
            for (const rincian of checkDataRincian) {
              await this.blDetailRincianService.delete(
                rincian.id,
                trx,
                modifiedby,
              );
            }
          }

          if (checkDataRincianBiaya.length > 0) {
            for (const rincianbiaya of checkDataRincianBiaya) {
              await this.blDetailRincianBiayaService.delete(
                rincianbiaya.id,
                trx,
                modifiedby,
              );
            }
          }
          await this.blDetailService.delete(detail.id, trx, modifiedby);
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
          postingdari: 'DELETE BL HEADER',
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

  async loadReportData(
    id: string,
    { username, judullaporan }: { username: string; judullaporan?: string },
    trx: any,
  ): Promise<Record<string, any[]>> {
    const result = await this.findOne(id, trx);
    const header = Array.isArray(result?.data) ? result.data : [];

    if (!header.length) {
      return { data: [], detail: [], detail_rincian: [] };
    }

    // limit 0 = ambil semua; cetakan butuh seluruh detail satu BL.
    const params: any = {
      search: undefined,
      filters: {},
      pagination: { page: 1, limit: 0 },
      sort: { sortBy: 'id', sortDirection: 'asc' },
    };

    const detailRes = await this.blDetailService.findAll(id, trx, params);
    const details = detailRes?.data ?? [];

    // relationId: kunci yang dipakai template .mrt untuk menyambungkan
    // detail_rincian ke detail induknya.
    const rincianRows: any[] = [];
    for (const detail of details) {
      const rincianRes = await this.blDetailRincianService.findAll(
        String(detail.id),
        trx,
        params,
      );
      for (const rincian of rincianRes?.data ?? []) {
        rincianRows.push({ ...rincian, relationId: detail.id });
      }
    }

    // Satu baris per rincian, kolom detail induknya ikut diulang — bentuk
    // yang sama dengan ShippingInstruction dan yang diharapkan
    // LaporanBL.mrt. Detail tanpa rincian tetap ikut satu baris supaya
    // tidak hilang dari cetakan.
    const detailRows = details.flatMap((item: any) => {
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

    return {
      data: header.map((row: any) => ({
        ...row,
        judullaporan: judullaporan ?? 'PT. TRANSPORINDO AGUNG SEJAHTERA',
        usercetak: username,
        tglcetak,
        judul: 'BILL OF LADING',
      })),
      detail: detailRows,
      detail_rincian: rincianRows,
    };
  }

  async processBl(schedule_id: number, trx: any) {
    try {
      const query = trx
        .from(trx.raw(`shippinginstructionheader as u`))
        .select([
          'u.nobukti as shippinginstruction_nobukti',
          'p.id as shippinginstructiondetail_id',
          'p.shippinginstructiondetail_nobukti as shippinginstructiondetail_nobukti',
          'p.asalpelabuhan',
          'p.consignee',
          'p.shipper',
          'p.comodity',
          'p.notifyparty',
          'emkl.nama as emkllain_nama',
          'pel.nama as pelayaran_nama',
        ])
        .leftJoin(
          'shippinginstructiondetail as p',
          'u.id',
          'p.shippinginstruction_id',
        )
        .leftJoin('emkl', 'p.emkl_id', 'emkl.id')
        .leftJoin('pelayaran as pel', 'p.containerpelayaran_id', 'pel.id')
        .where('u.schedule_id', schedule_id);

      const data = await query;

      return {
        data,
      };
    } catch (error) {
      console.error('Error to findAll Orderan Muatan', error);
      throw new Error(error);
    }
  }

  private async hitungNominalRincianBiaya(
    daftarBiaya: { id: any; nama?: string }[],
    _trx: any,
  ): Promise<Map<string, number>> {
    const NOMINAL_SEMENTARA_PER_NAMA: Record<string, number> = {
      'BIAYA TRUCKING MUAT': 1500000,
      'OPERATIONAL PELABUHAN': 750000,
      'DOKUMEN BL': 250000,
      SEAL: 100000,
    };
    const NOMINAL_SEMENTARA_DEFAULT = 0;

    return new Map(
      daftarBiaya.map((biaya) => [
        String(biaya.id),
        NOMINAL_SEMENTARA_PER_NAMA[String(biaya.nama ?? '').toUpperCase()] ??
          NOMINAL_SEMENTARA_DEFAULT,
      ]),
    );
  }

  async processBlRincianBiaya(trx: any) {
    try {
      const getIdStatusYa = await trx
        .from(trx.raw(`parameter as u`))
        .select('id')
        .where('grp', 'STATUS NILAI')
        .where('subgrp', 'STATUS NILAI')
        .where('text', 'YA')
        .first();

      const query = trx
        .from(trx.raw(`biayaemkl as u`))
        .select(['u.id', 'u.nama', 'u.keterangan', 'u.statusbiayabl'])
        .where('u.statusbiayabl', getIdStatusYa.id);

      const daftarBiaya = await query;
      const nominalPerBiaya = await this.hitungNominalRincianBiaya(
        daftarBiaya,
        trx,
      );

      // `nominal` ikut dikirim supaya form BL tinggal memakainya apa adanya —
      // tidak ada perhitungan yang diduplikasi di frontend.
      const data = daftarBiaya.map((biaya: any) => ({
        ...biaya,
        nominal: nominalPerBiaya.get(String(biaya.id)) ?? 0,
      }));

      return {
        data,
      };
    } catch (error) {
      console.error('Error to findAll Orderan Muatan', error);
      throw new Error(error);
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
        // const validasi = await this.globalService.checkUsed(
        //   'akunpusat',
        //   'type_id',
        //   value,
        //   trx,
        // );
        // return validasi;

        return {
          status: 'success',
          message: 'Data aman untuk dihapus.',
        };
      }
    } catch (error) {
      console.error('Error di checkValidasi:', error);
      throw new InternalServerErrorException('Failed to check validation');
    }
  }

  async exportToExcel(data: any, id: any) {
    const dataHeader = data.data[0];
    const workbook = new Workbook();

    // GROUP DATA JADI ARRAY DENGAN KEY BERDASARKAN BLDETAIL_NOBUKTI
    const grouped: Record<string, any[]> = data.data.reduce(
      (acc, item) => {
        if (!acc[item.bldetail_nobukti]) acc[item.bldetail_nobukti] = [];
        acc[item.bldetail_nobukti].push(item);
        return acc;
      },
      {} as Record<string, any[]>,
    );

    // Mendefinisikan header kolom
    const headers = [
      'NO.',
      'JOB',
      'NO CONT / SEAL',
      'FREIGHT',
      'SEAL PELAYARAN',
      'DOKUMEN BL',
      'OPERASIONAL',
    ];

    for (const [blDetailNo, rows] of Object.entries(grouped)) {
      const worksheet = workbook.addWorksheet(blDetailNo);

      worksheet.mergeCells('A1:G1');
      worksheet.mergeCells('A2:G2');
      worksheet.getCell('A1').value = 'PT. TRANSPORINDO AGUNG SEJAHTERA';
      worksheet.getCell('A2').value = 'BILL OF LADING';

      ['A1', 'A2', 'A3'].forEach((cellKey, i) => {
        worksheet.getCell(cellKey).alignment = {
          horizontal: 'center',
          vertical: 'middle',
        };
        worksheet.getCell(cellKey).font = {
          name: 'Tahoma',
          size: i === 0 ? 14 : 10,
          bold: true,
        };
      });

      worksheet.getCell('B5').value = 'NO BL HEADER :';
      worksheet.getCell('B6').value = 'NO BL :';
      worksheet.getCell('B7').value = 'NO SHIPPING :';
      worksheet.getCell('C5').value = dataHeader.nobukti;
      worksheet.getCell('C6').value = blDetailNo;
      worksheet.getCell('C7').value = dataHeader.shippinginstruction_nobukti;

      headers.forEach((header, index) => {
        const cell = worksheet.getCell(9, index + 1);
        cell.value = header;
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFF00' },
        };
        cell.font = { bold: true, name: 'Tahoma', size: 10 };
        cell.alignment = {
          horizontal: 'center',
          vertical: 'middle',
        };

        cell.border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' },
        };
      });

      rows.forEach((row, rowIndex) => {
        const currentRow = rowIndex + 10;
        const rowValues = [
          rowIndex + 1,
          row.orderanmuatan_nobukti,
          `${row.nocontainer} / ${row.noseal}`,
          '',
          '',
          '',
          '',
        ];

        rowValues.forEach((value, colIndex) => {
          const cell = worksheet.getCell(currentRow, colIndex + 1);

          cell.value = value ?? '';
          cell.font = { name: 'Tahoma', size: 10 };
          cell.alignment = {
            horizontal: colIndex === 0 ? 'right' : 'left',
            vertical: 'middle',
          };
          cell.border = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' },
          };
        });
      });

      worksheet.columns
        .filter((c): c is Column => !!c)
        .forEach((col) => {
          let maxLength = 0;
          col.eachCell({ includeEmpty: true }, (cell) => {
            const cellValue = cell.value ? cell.value.toString() : '';
            maxLength = Math.max(maxLength, cellValue.length);
          });
          col.width = maxLength + 2;
        });

      worksheet.getColumn(1).width = 6;
    }

    const tempDir = path.resolve(process.cwd(), 'tmp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const tempFilePath = path.resolve(tempDir, `laporan_BL_${Date.now()}.xlsx`);
    await workbook.xlsx.writeFile(tempFilePath);

    return tempFilePath;
  }
}
