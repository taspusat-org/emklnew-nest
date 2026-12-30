import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { CreatePengeluaranemklgantungheaderDto } from './dto/create-pengeluaranemklgantungheader.dto';
import { UpdatePengeluaranemklgantungheaderDto } from './dto/update-pengeluaranemklgantungheader.dto';
import { RedisService } from 'src/common/redis/redis.service';
import {
  withUuidV7,
  formatDateToSQL,
  calculateItemIndex,
  getFetchedPages,
  UtilsService,
  escapeLike,
} from 'src/utils/utils.service';
import { tandatanya } from 'src/utils/utils.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { numberToTerbilang } from 'src/utils/terbilang';
import { RunningNumberService } from '../running-number/running-number.service';
import { LocksService } from '../locks/locks.service';
import { GlobalService } from '../global/global.service';
import { PengeluaranemklgantungdetailService } from '../pengeluaranemklgantungdetail/pengeluaranemklgantungdetail.service';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { Column, Workbook } from 'exceljs';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class PengeluaranemklgantungheaderService {
  constructor(
    // Inject wrapper RedisService (BUKAN raw 'REDIS_CLIENT'): set/get/del cache
    // jadi best-effort sehingga create/update tidak gagal 500 "Stream isn't
    // writeable" saat Redis mati. Lihat pengeluaranheader.service.ts.
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
    private readonly runningNumberService: RunningNumberService,
    private readonly locksService: LocksService,
    private readonly globalService: GlobalService,
    private readonly pengeluaranemklgantungdetailService: PengeluaranemklgantungdetailService,
  ) {}

  private readonly tableName = 'pengeluaranemklgantungheader';
  async create(data: any, trx: any) {
    try {
      let grp = '';
      let subgrp = '';
      const insertData = {
        nobukti: data.nobukti,
        tglbukti: formatDateToSQL(data.tglbukti),
        tgljatuhtempo: formatDateToSQL(data.tgljatuhtempo),
        keterangan: data.keterangan ?? null,
        karyawan_id: data.karyawan_id ?? null,
        jenisposting: data.jenisposting,
        bank_id: data.bank_id ?? null,
        // JANGAN '' di sini. Kolomnya ber-DEFAULT '' sekaligus FK ke
        // kasgantungheader(nobukti), dan tidak ada nobukti kosong di sana,
        // jadi insert dengan '' selalu ditolak dan SIMPAN gagal.
        kasgantung_nobukti: data.kasgantung_nobukti || null,
        statusformat: data.format ?? null,
        info: data.info ?? null,
        modifiedby: data.modifiedby ?? null,
        pengeluaranemklgantung_id: data.pengeluaranemklgantung_id ?? null,
        created_at: this.utilsService.getTime(),
        updated_at: this.utilsService.getTime(),
      };
      // Uppercase HANYA kolom teks manusiawi di bawah. Sisanya (id, *_id,
      // status*, dan kolom FK lain) adalah identifier: mayoritas id master
      // kini uuid v7 HURUF KECIL, jadi blanket uppercase menulis id yang
      // tidak ada. Tanpa FK, Postgres menerimanya diam-diam sehingga lookup
      // tampil kosong dan perubahan terlihat "tidak tersimpan" — lihat
      // pengeluaranheader.service.ts.
      ['nobukti', 'keterangan'].forEach((field) => {
        if (typeof insertData[field] === 'string') {
          insertData[field] = insertData[field].toUpperCase();
        }
      });
      // knex menolak binding undefined SEBELUM query jalan, jadi penjagaan
      // `!parameter` di bawah tidak pernah tercapai dan SIMPAN balas 500.
      if (!String(data.format ?? '').trim()) {
        throw new BadRequestException([
          { path: ['format'], message: 'FORMAT WAJIB DIISI' },
        ]);
      }
      const parameter = await trx('parameter')
        .select('grp', 'subgrp')
        .where('id', data.format)
        .first();
      // FORMAT yang tidak ada di tabel parameter bikin `parameter` undefined,
      // dan baris di bawah dulu langsung membaca .grp — SIMPAN balas 500 tanpa
      // petunjuk apa pun. Ini isian yang salah, jadi 400 dengan path field-nya.
      if (!parameter) {
        throw new BadRequestException([
          { path: ['format'], message: 'FORMAT tidak valid' },
        ]);
      }
      grp = parameter.grp;
      subgrp = parameter.subgrp;
      const nomorBukti = await this.runningNumberService.generateRunningNumber(
        trx,
        grp,
        subgrp,
        this.tableName,
        String(insertData.tglbukti),
      );
      insertData.nobukti = nomorBukti;

      const insertedItems = await trx(this.tableName)
        .insert(await withUuidV7(trx, insertData))
        .returning('*');

      // `data.details` bisa tidak ada sama sekali (mis. request tanpa detail):
      // `.length` pada undefined melempar TypeError dan balas 500.
      if ((data.details ?? []).length > 0) {
        const detailsWithNobukti = data.details.map((detail: any) => {
          const { nobukti, ...rest } = detail;
          return {
            ...rest,
            nobukti: nomorBukti, // Inject nobukti into each detail
            // Kolom ini ber-FK ke pengeluaranemklgantungheader(nobukti), jadi
            // isinya nobukti header ini sendiri — bukan nobukti modul lain.
            pengeluaranemklgantung_nobukti: nomorBukti,
            modifiedby: insertData.modifiedby,
          };
        });
        // Pass the updated details with nobukti to the detail creation  service
        await this.pengeluaranemklgantungdetailService.create(
          detailsWithNobukti,
          insertedItems[0].id,
          trx,
        );
      }

      const newItem = insertedItems[0];

      const { itemIndex, pageNumber, fetchedPages, pagedData } =
        await this.resolveGridPosition(trx, newItem.id, data);

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: `ADD PENGELUARAN EMKL GANTUNG HEADER`,
          idtrans: newItem.id,
          nobuktitrans: newItem.id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: newItem.modifiedby ?? null,
        },
        trx,
      );

      return {
        newItem,
        itemIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      // HttpException JANGAN dibungkus ulang: 400 dari validasi isian ikut
      // berubah jadi Error biasa, dan controller memulangkannya sebagai 500
      // tanpa pesan field apa pun. Pola yang sama dipakai di delete().
      if (error instanceof HttpException) {
        throw error;
      }
      console.error(error);
      throw new InternalServerErrorException(
        'TERJADI KESALAHAN PADA SISTEM. SILAKAN COBA LAGI ATAU HUBUNGI ADMINISTRATOR.',
      );
    }
  }

  // ─── Query dasar ───────────────────────────────────────────────────────────

  // Tidak ada view vpengeluaranemklgantungheader (berbeda dengan vblheader /
  // vshippinginstructionheader), jadi relasinya dirakit di sini supaya query
  // data, count, dan perhitungan posisi memakai sumber yang persis sama.
  private baseQuery(trx: any) {
    return (
      trx(`${this.tableName} as u`)
        .leftJoin('karyawan as k', 'u.karyawan_id', 'k.id')
        .leftJoin('bank as b', 'u.bank_id', 'b.id')
        // Join lewat id, BUKAN lewat statusformat. Ratusan baris
        // pengeluaranemklgantung memakai format parameter yang sama, jadi
        // join by format menggandakan setiap header sebanyak itu (fan-out):
        // totalItems, filter, dan posisi grid semuanya ikut salah.
        .leftJoin(
          'pengeluaranemklgantung as pe',
          'u.pengeluaranemklgantung_id',
          'pe.id',
        )
        // jenisposting masih bigint (id lama) sedangkan parameter.id sudah text
        // sejak migrasi UUID. Tanpa cast, SELURUH query gagal di parse dengan
        // "operator does not exist: bigint = text" — grid tidak pernah tampil.
        .leftJoin('parameter as p', trx.raw('u.jenisposting::text = p.id'))
    );
  }

  private selectColumns(trx: any) {
    return [
      'u.id',
      'u.nobukti',
      trx.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
      trx.raw("TO_CHAR(u.tgljatuhtempo, 'DD-MM-YYYY') as tgljatuhtempo"),
      'u.keterangan',
      'u.karyawan_id',
      'k.nama as karyawan_nama',
      'u.jenisposting',
      'p.text as jenisposting_nama',
      'u.bank_id',
      'b.nama as bank_nama',
      'u.kasgantung_nobukti',
      'u.pengeluaranemklgantung_id',
      'u.statusformat',
      'pe.nama as statusformat_nama',
      'u.info',
      'u.modifiedby',
      trx.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      trx.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      // Link dirakit per baris, bukan lewat temp table + STRING_AGG: kuncinya
      // id baris sendiri sehingga tidak ada fan-out, dan temp table lama
      // mendeklarasikan id sebagai integer padahal id sudah bertipe text.
      trx.raw(`
        CASE
          WHEN u.kasgantung_nobukti IS NULL OR u.kasgantung_nobukti = '' THEN NULL
          ELSE '<a target="_blank" className="link-color" href="/dashboard/kas-gantung' || ${tandatanya} || 'kasgantung_nobukti=' ||
               u.kasgantung_nobukti ||
               '"><HighlightWrapper value="' || u.kasgantung_nobukti || '" /></a>'
        END as link
      `),
    ];
  }

  private applyFilters(
    qb: any,
    filters: Record<string, any> | undefined,
    search?: string,
  ): void {
    // tglDari/tglSampai bukan kolom — keduanya jadi rentang tglbukti.
    // 'link' kolom hasil rakitan, tidak bisa jadi predikat.
    const excludeSearchKeys = ['tglDari', 'tglSampai', 'link'];

    if (filters?.tglDari && filters?.tglSampai) {
      qb.whereBetween('u.tglbukti', [
        formatDateToSQL(String(filters.tglDari)),
        formatDateToSQL(String(filters.tglSampai)),
      ]);
    }

    const kolom = (field: string): string | null => {
      switch (field) {
        case 'karyawan_nama':
          return 'k.nama';
        case 'bank_nama':
          return 'b.nama';
        case 'jenisposting_nama':
          return 'p.text';
        case 'statusformat_nama':
          return 'pe.nama';
        default:
          return `u.${field}`;
      }
    };
    const kolomTanggal = (field: string) =>
      field === 'tglbukti' || field === 'tgljatuhtempo'
        ? "'DD-MM-YYYY'"
        : field === 'created_at' || field === 'updated_at'
          ? "'DD-MM-YYYY HH24:MI:SS'"
          : null;

    // `jenisposting` bertipe bigint. `ilike` langsung ke kolom non-teks
    // melempar 42883 (operator does not exist: bigint ~~* unknown) dan
    // menggagalkan SELURUH pencarian/filter modul ini. Pola `??::text ilike ?`
    // sama dengan emkl & estimasi-biaya-header.
    const likeKolom = (col: string, pola: string): [string, string[]] => [
      `${col}::text ilike ?`,
      [pola],
    ];

    const searchFields = Object.keys(filters || {}).filter(
      (k) => !excludeSearchKeys.includes(k),
    );

    if (search && searchFields.length > 0) {
      const sanitized = String(search).trim();
      qb.where((inner: any) => {
        searchFields.forEach((field) => {
          const col = kolom(field);
          if (!col) return;
          const fmt = kolomTanggal(field);
          if (fmt) {
            inner.orWhereRaw(`TO_CHAR(${col}, ${fmt}) ilike ?`, [
              `%${escapeLike(sanitized)}%`,
            ]);
          } else {
            const [sql, bind] = likeKolom(col, `%${escapeLike(sanitized)}%`);
            inner.orWhereRaw(sql, bind);
          }
        });
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      if (excludeSearchKeys.includes(key)) return;
      if (rawValue === null || rawValue === undefined || rawValue === '')
        return;

      const col = kolom(key);
      if (!col) return;
      const value = String(rawValue);
      const fmt = kolomTanggal(key);
      if (fmt) {
        qb.andWhereRaw(`TO_CHAR(${col}, ${fmt}) ilike ?`, [
          `%${escapeLike(value)}%`,
        ]);
      } else {
        const [sql, bind] = likeKolom(col, `%${escapeLike(value)}%`);
        qb.andWhereRaw(sql, bind);
      }
    });
  }

  private resolveSortColumn(sortBy: string): string {
    switch (sortBy) {
      case 'karyawan_nama':
        return 'k.nama';
      case 'bank_nama':
        return 'b.nama';
      case 'jenisposting_nama':
        return 'p.text';
      case 'statusformat_nama':
        return 'pe.nama';
      default:
        // Fallback wajib: create/update memanggil ini dengan payload yang
        // kadang tidak membawa sortBy, dan `u.undefined` bikin query gagal.
        return `u.${sortBy || 'nobukti'}`;
    }
  }

  /**
   * Posisi 1-based baris `id` pada urutan grid — dihitung lewat COUNT, bukan
   * dengan menarik seluruh baris hasil filter ke memori lalu findIndex.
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
        `Simpan pengeluaran emkl gantung header ${id} berhasil, tetapi posisi grid pasca-simpan gagal dihitung:`,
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
      // supaya tidak cuma berisi satu baris).
      const customOffset = pagination?.customOffset;
      let limit = pagination?.limit ?? 0;

      const sortBy = sort?.sortBy || 'nobukti';
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
      const safeFilters = filters || {};

      // Count IKUT difilter. Versi lama menghitung seluruh isi tabel
      // (count tanpa where), sehingga totalItems & totalPages salah begitu
      // ada filter/pencarian/periode — grid merasa masih ada halaman lain.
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
      console.error('Error to findAll Pengeluaran Emkl Gantung Header', error);
      throw new InternalServerErrorException('Failed to fetch data');
    }
  }

  async findOne(id: string, trx: any) {
    try {
      // Memakai baseQuery/selectColumns yang sama dengan findAll: versi lama
      // menyalin join-nya sendiri, ikut membawa join parameter yang gagal
      // (bigint = text) dan menjoin `pengeluaranemkl` — tabel modul lain.
      const data = await this.baseQuery(trx)
        .select(this.selectColumns(trx))
        .where('u.id', id);

      return {
        data: data,
      };
    } catch (error) {
      console.error(
        'Error fetching data pengeluaran emkl gantung header by id:',
        error,
      );
      throw new InternalServerErrorException(
        'Failed to fetch data pengeluaran emkl gantung header by id',
      );
    }
  }

  // ─── Export Excel (background job) ─────────────────────────────────────────

  private readonly EXPORT_COLUMNS = [
    'u.nobukti',
    'u.keterangan',
    'u.kasgantung_nobukti',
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

    const query = this.baseQuery(db)
      .select([
        ...this.EXPORT_COLUMNS,
        'k.nama as karyawan_nama',
        'b.nama as bank_nama',
        'pe.nama as statusformat_nama',
        db.raw("TO_CHAR(u.tglbukti, 'DD-MM-YYYY') as tglbukti"),
        db.raw("TO_CHAR(u.tgljatuhtempo, 'DD-MM-YYYY') as tgljatuhtempo"),
        db.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        db.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      ])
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
    const result = await this.baseQuery(db)
      .count('u.id as total')
      .modify((qb: any) => this.applyFilters(qb, filters, search))
      .first();

    return Number(result?.total ?? 0);
  }

  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN PENGELUARAN EMKL GANTUNG',
      'Data Export',
    ],
    headers: [
      'NO.',
      'NO BUKTI',
      'TGL BUKTI',
      'TGL JATUH TEMPO',
      'BANK',
      'KARYAWAN',
      'KETERANGAN',
      'JENIS PENGELUARAN',
      'NO BUKTI KAS GANTUNG',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [5, 25, 15, 18, 20, 25, 35, 25, 25, 20, 22, 22],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nobukti,
      row.tglbukti,
      row.tgljatuhtempo,
      row.bank_nama,
      row.karyawan_nama,
      row.keterangan,
      row.statusformat_nama,
      row.kasgantung_nobukti,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  /**
   * Dataset cetakan: header + detail-nya, dirakit di BACKEND lalu dipakai
   * ReportJobService untuk merender .mrt. Frontend hanya mengirim id.
   */
  async loadReportData(
    id: string,
    { username, judullaporan }: { username: string; judullaporan?: string },
    trx: any,
  ): Promise<Record<string, any[]>> {
    const result = await this.findOne(id, trx);
    const header = Array.isArray(result?.data) ? result.data : [];

    if (!header.length) {
      return { data: [], detail: [] };
    }

    const detailRes = await this.pengeluaranemklgantungdetailService.findAll(
      {
        search: undefined,
        filters: { nobukti: header[0].nobukti },
        sort: { sortBy: 'id', sortDirection: 'asc' },
      } as any,
      trx,
    );
    const detail = detailRes?.data ?? [];

    const totalNominal = detail.reduce(
      (sum: number, item: any) => sum + Number(item.nominal || 0),
      0,
    );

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
        terbilang: numberToTerbilang(totalNominal),
        judul: 'PENGELUARAN EMKL GANTUNG',
      })),
      detail,
    };
  }

  async update(id: any, data: any, trx: any) {
    try {
      const {
        sortBy,
        sortDirection,
        filters,
        search,
        page,
        limit,
        jenisposting_nama,
        format,
        statusformat_nama,
        bank_nama,
        karyawan_nama,
        details,
        ...insertData
      } = data;
      // Uppercase HANYA kolom teks manusiawi di bawah. Sisanya (id, *_id,
      // status*, dan kolom FK lain) adalah identifier: mayoritas id master
      // kini uuid v7 HURUF KECIL, jadi blanket uppercase menulis id yang
      // tidak ada. Tanpa FK, Postgres menerimanya diam-diam sehingga lookup
      // tampil kosong dan perubahan terlihat "tidak tersimpan" — lihat
      // pengeluaranheader.service.ts.
      ['nobukti', 'keterangan'].forEach((field) => {
        if (typeof insertData[field] === 'string') {
          insertData[field] = insertData[field].toUpperCase();
        }
      });
      insertData.tglbukti = formatDateToSQL(String(insertData?.tglbukti)); // Fungsi untuk format
      insertData.tgljatuhtempo = formatDateToSQL(
        String(insertData?.tgljatuhtempo),
      ); // Fungsi untuk format

      const existingData = await trx(this.tableName).where('id', id).first();
      const hasChanges = this.utilsService.hasChanges(insertData, existingData);

      if (hasChanges) {
        insertData.updated_at = this.utilsService.getTime();

        await trx(this.tableName).where('id', id).update(insertData);
      }
      if (details.length > 0) {
        const detailsWithNobukti = details.map((detail: any) => {
          const { nobukti, ...rest } = detail;

          return {
            ...rest,
            // id ASLI dipertahankan (bl-header: `id: detail.id || 0`). Memaksa
            // '0' membuat setiap edit menghapus lalu menyisipkan ulang seluruh
            // detail, sehingga id dan jejaknya hilang.
            id: detail.id ?? '0',
            nobukti: existingData.nobukti,
            pengeluaranemklgantung_nobukti: existingData.nobukti,
            modifiedby: insertData.modifiedby,
          };
        });

        // Pass the updated details with nobukti to the detail creation service
        await this.pengeluaranemklgantungdetailService.create(
          detailsWithNobukti,
          id,
          trx,
        );
      }
      const { itemIndex, pageNumber, fetchedPages, pagedData } =
        await this.resolveGridPosition(trx, id, {
          search,
          filters,
          sortBy,
          sortDirection,
          limit,
        });

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: `EDIT PENGELUARAN EMKL GANTUNG HEADER`,
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(data),
          modifiedby: insertData.modifiedby,
        },
        trx,
      );

      return {
        updatedData: {
          id,
          ...data,
        },
        itemIndex,
        pageNumber,
        fetchedPages,
        pagedData,
      };
    } catch (error) {
      // HttpException JANGAN dibungkus ulang: 400 dari validasi isian ikut
      // berubah jadi Error biasa, dan controller memulangkannya sebagai 500
      // tanpa pesan field apa pun. Pola yang sama dipakai di delete().
      if (error instanceof HttpException) {
        throw error;
      }
      console.error(error);
      throw new InternalServerErrorException(
        'TERJADI KESALAHAN PADA SISTEM. SILAKAN COBA LAGI ATAU HUBUNGI ADMINISTRATOR.',
      );
    }
  }

  async delete(id: string, trx: any, modifiedby: string) {
    try {
      // `lockAndDestroy` memulangkan `true` kalau barisnya tidak ada, bukan
      // error — tanpa cek ini DELETE id asing dijawab 200 "berhasil".
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException(
          'DATA PENGELUARAN EMKL GANTUNG HEADER TIDAK DITEMUKAN.',
        );
      }

      const deletedDataDetail = await this.utilsService.lockAndDestroy(
        id,
        'pengeluaranemklgantungdetail',
        'pengeluaranemklgantungheader_id',
        trx,
      );
      const deletedData = await this.utilsService.lockAndDestroy(
        id,
        this.tableName,
        'id',
        trx,
      );

      if (deletedDataDetail) {
        await this.logTrailService.create(
          {
            namatabel: 'pengeluaranemklgantungdetail',
            postingdari: 'DELETE PENGELUARAN EMKL GANTUNG DETAIL',
            idtrans: deletedDataDetail.id,
            nobuktitrans: deletedDataDetail.id,
            aksi: 'DELETE',
            datajson: JSON.stringify(deletedDataDetail),
            modifiedby: modifiedby,
          },
          trx,
        );
      }

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE PENGELUARAN EMKL GANTUNG HEADER',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'DELETE',
          datajson: JSON.stringify(deletedData),
          modifiedby: modifiedby,
        },
        trx,
      );

      return { status: 200, message: 'Data deleted successfully', deletedData };
    } catch (error) {
      console.error('Error deleting data:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException('Failed to delete data');
    }
  }

  async exportToExcel(data: any[], trx: any) {
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet('Data Export');

    // Header laporan
    worksheet.mergeCells('A1:D1');
    worksheet.mergeCells('A2:D2');
    worksheet.mergeCells('A3:D3');
    worksheet.getCell('A1').value = 'PT. TRANSPORINDO AGUNG SEJAHTERA';
    worksheet.getCell('A2').value = 'LAPORAN PENGELUARAN EMKL GANTUNG';
    worksheet.getCell('A3').value = 'Data Export';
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

    let currentRow = 5;

    for (const h of data) {
      const detailRes = await this.pengeluaranemklgantungdetailService.findAll(
        {
          filters: {
            nobukti: h.nobukti,
          },
        },
        trx,
      );
      const details = detailRes.data ?? [];

      const headerInfo = [
        ['No Bukti', h.nobukti ?? ''],
        ['Tanggal Bukti', h.tglbukti ?? ''],
        ['Keterangan', h.keterangan ?? ''],
      ];

      headerInfo.forEach(([label, value]) => {
        worksheet.getCell(`A${currentRow}`).value = label;
        worksheet.getCell(`A${currentRow}`).font = {
          bold: true,
          name: 'Tahoma',
          size: 10,
        };
        worksheet.getCell(`B${currentRow}`).value = value;
        worksheet.getCell(`B${currentRow}`).font = { name: 'Tahoma', size: 10 };
        currentRow++;
      });

      currentRow++;

      if (details.length > 0) {
        const tableHeaders = ['NO.', 'NO BUKTI', 'KETERANGAN', 'NOMINAL'];
        tableHeaders.forEach((header, index) => {
          const cell = worksheet.getCell(currentRow, index + 1);
          cell.value = header;
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFFF00' },
          };
          cell.font = { bold: true, name: 'Tahoma', size: 10 };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.border = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' },
          };
        });
        currentRow++;

        details.forEach((d: any, detailIndex: number) => {
          const rowValues = [
            detailIndex + 1,
            d.nobukti ?? '',
            d.keterangan ?? '',
            d.nominal ?? '',
          ];
          rowValues.forEach((value, colIndex) => {
            const cell = worksheet.getCell(currentRow, colIndex + 1);
            cell.value = value;
            cell.font = { name: 'Tahoma', size: 10 };

            // kolom angka rata kanan, selain itu rata kiri
            if (colIndex === 3) {
              // kolom nominal
              cell.alignment = { horizontal: 'right', vertical: 'middle' };
            } else if (colIndex === 0) {
              // kolom nomor
              cell.alignment = { horizontal: 'center', vertical: 'middle' };
            } else {
              cell.alignment = { horizontal: 'left', vertical: 'middle' };
            }

            cell.border = {
              top: { style: 'thin' },
              left: { style: 'thin' },
              bottom: { style: 'thin' },
              right: { style: 'thin' },
            };
          });
          currentRow++;
        });

        // Tambahkan total nominal
        const totalNominal = details.reduce((sum: number, d: any) => {
          return sum + (parseFloat(d.nominal) || 0);
        }, 0);

        // Row total dengan border atas tebal
        const totalRow = currentRow;
        worksheet.getCell(`A${totalRow}`).value = 'TOTAL';
        worksheet.getCell(`A${totalRow}`).font = {
          bold: true,
          name: 'Tahoma',
          size: 10,
        };
        worksheet.getCell(`A${totalRow}`).alignment = {
          horizontal: 'left',
          vertical: 'middle',
        };
        worksheet.getCell(`A${totalRow}`).border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' },
        };

        worksheet.mergeCells(`A${totalRow}:C${totalRow}`);

        worksheet.getCell(`D${totalRow}`).value = totalNominal;
        worksheet.getCell(`D${totalRow}`).font = {
          bold: true,
          name: 'Tahoma',
          size: 10,
        };
        worksheet.getCell(`D${totalRow}`).alignment = {
          horizontal: 'right',
          vertical: 'middle',
        };
        worksheet.getCell(`D${totalRow}`).border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' },
        };

        currentRow++;
      }
    }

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

    worksheet.getColumn(1).width = 20;
    worksheet.getColumn(2).width = 30;

    const tempDir = path.resolve(process.cwd(), 'tmp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    const tempFilePath = path.resolve(
      tempDir,
      `laporan_pengeluaran_emkl${Date.now()}.xlsx`,
    );
    await workbook.xlsx.writeFile(tempFilePath);

    return tempFilePath;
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
        // Selain detailnya sendiri (ikut terhapus di delete()), tidak ada
        // tabel lain yang menunjuk header ini lewat FK, jadi tidak ada yang
        // perlu dijaga di sini.
        return { status: 'success', message: 'Data aman untuk dihapus.' };
      }
    } catch (error) {
      console.error('Error di checkValidasi:', error);
      throw new InternalServerErrorException('Failed to check validation');
    }
  }
}
