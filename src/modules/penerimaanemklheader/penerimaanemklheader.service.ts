import {
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  OnModuleInit,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CreatePenerimaanemklheaderDto } from './dto/create-penerimaanemklheader.dto';
import { UpdatePenerimaanemklheaderDto } from './dto/update-penerimaanemklheader.dto';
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
import { PenerimaanemkldetailService } from '../penerimaanemkldetail/penerimaanemkldetail.service';
import { PengeluaranheaderService } from '../pengeluaranheader/pengeluaranheader.service';
import { HutangheaderService } from '../hutangheader/hutangheader.service';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { Column, Workbook } from 'exceljs';
import * as fs from 'fs';
import * as path from 'path';
import { PenerimaanheaderService } from '../penerimaanheader/penerimaanheader.service';

@Injectable()
export class PenerimaanemklheaderService implements OnModuleInit {
  private penerimaanheaderService: PenerimaanheaderService;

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
    private readonly penerimaanemkldetailService: PenerimaanemkldetailService,
    private readonly moduleRef: ModuleRef,
    private readonly hutangheaderService: HutangheaderService,
  ) {}

  onModuleInit() {
    this.penerimaanheaderService = this.moduleRef.get(PenerimaanheaderService, {
      strict: false,
    });
  }

  private readonly tableName = 'penerimaanemklheader';
  async create(data: any, trx: any) {
    try {
      let penerimaanNoBukti = data.penerimaan_nobukti;
      let grp = '';
      let subgrp = '';
      let postingdari = '';
      const memoExpr = '(CASE WHEN memo IS JSON THEN memo::jsonb END)'; // Convert TEXT/NTEXT -> text
      // Format nomor bukti melekat pada jenis PENERIMAAN EMKL, jadi cukup
      // penerimaanemkl_id kalau pemanggil tidak mengirim format.
      if (!data.format && data.penerimaanemkl_id) {
        const jenisPenerimaan = await trx('penerimaanemkl')
          .select('format')
          .where('id', data.penerimaanemkl_id)
          .first();
        data.format = jenisPenerimaan?.format;
      }
      const insertData = {
        nobukti: data.nobukti,
        tglbukti: formatDateToSQL(data.tglbukti),
        tgljatuhtempo: formatDateToSQL(data.tgljatuhtempo),
        keterangan: data.keterangan ?? null,
        karyawan_id: data.karyawan_id ?? null,
        jenisposting: data.jenisposting,
        bank_id: data.bank_id ?? null,
        nowarkat: data.nowarkat ?? null,
        penerimaan_nobukti:
          penerimaanNoBukti ?? data.penerimaan_nobukti ?? null,
        pengeluaran_nobukti: data.pengeluaran_nobukti ?? null,
        // JANGAN '' di sini. Kolomnya punya FK ke hutangheader(nobukti) dan
        // tidak ada nobukti kosong di sana, jadi insert dengan '' selalu
        // ditolak dan SIMPAN gagal untuk semua jenis penerimaan.
        hutang_nobukti: data.hutang_nobukti ?? null,
        statusformat: data.format ?? null,
        info: data.info ?? null,
        modifiedby: data.modifiedby ?? null,
        penerimaanemkl_id: data.penerimaanemkl_id ?? null,
        created_at: this.utilsService.getTime(),
        updated_at: this.utilsService.getTime(),
      };
      // Uppercase HANYA kolom teks manusiawi di bawah. Sisanya (id, *_id,
      // status*, dan kolom FK lain) adalah identifier: mayoritas id master
      // kini uuid v7 HURUF KECIL, jadi blanket uppercase menulis id yang
      // tidak ada. Tanpa FK, Postgres menerimanya diam-diam sehingga lookup
      // tampil kosong dan perubahan terlihat "tidak tersimpan" — lihat
      // pengeluaranheader.service.ts.
      ['nobukti', 'keterangan', 'nowarkat'].forEach((field) => {
        if (typeof insertData[field] === 'string') {
          insertData[field] = insertData[field].toUpperCase();
        }
      });
      // knex menolak binding undefined SEBELUM query jalan, jadi error-nya
      // keluar sebagai 500 tanpa petunjuk field.
      if (!String(data.format ?? '').trim()) {
        throw new BadRequestException([
          { path: ['format'], message: 'FORMAT WAJIB DIISI' },
        ]);
      }
      const parameter = await trx('parameter')
        .select(
          'grp',
          'subgrp',
          // Tabel parameter tidak punya kolom memo_nama; isinya ada di dalam
          // JSON kolom memo. Tanpa ini postingdari selalu undefined dan
          // penerimaan induk tersimpan tanpa keterangan asal posting.
          trx.raw(`JSON_VALUE(${memoExpr}, '$.MEMO') AS memo_nama`),
        )
        .where('id', data.format)
        .first();
      if (!parameter) {
        throw new BadRequestException([
          { path: ['format'], message: 'FORMAT tidak valid' },
        ]);
      }
      if (data.coaproses) {
        const penerimaanemklformat = await trx('penerimaanemkl')
          .where('coaproses', data.coaproses)
          .first();
        insertData.penerimaanemkl_id = penerimaanemklformat.id;
      }
      grp = parameter.grp;
      subgrp = parameter.subgrp;
      postingdari = parameter.memo_nama;
      const nomorBukti = await this.runningNumberService.generateRunningNumber(
        trx,
        grp,
        subgrp,
        this.tableName,
        String(insertData.tglbukti),
      );
      insertData.nobukti = nomorBukti;

      // Header sendiri HARUS tersimpan sebelum penerimaan induk dibuat:
      // penerimaandetail.penerimaanemklheader_nobukti punya FK ke nobukti ini
      // (FK_penerimaandetail_penerimaanemklheader_nobukti, tidak deferrable),
      // jadi urutan sebaliknya selalu ditolak Postgres.
      const insertedItems = await trx(this.tableName)
        .insert(await withUuidV7(trx, insertData))
        .returning('*');

      if (!data.coaproses) {
        const coakredit = await this.resolveCoaKredit(
          trx,
          data.format,
          data.coakredit,
        );
        const requestPenerimaan = {
          tglbukti: insertData.tglbukti,
          keterangan: insertData.keterangan,
          bank_id: insertData.bank_id,
          nowarkat: insertData.nowarkat,
          postingdari: postingdari,
          // WAJIB diteruskan. penerimaanheader.create meneruskannya ke
          // jurnalumumheader yang kolom modifiedby-nya NOT NULL, jadi tanpa
          // ini SIMPAN gagal 500 untuk semua jenis non-coaproses.
          modifiedby: insertData.modifiedby,
        };

        const penerimaanDetails = data.details.map((detail: any) => {
          return {
            ...detail,
            coa: coakredit,
            penerimaanemklheader_nobukti: nomorBukti,
            modifiedby: data.modifiedby,
          };
        });

        const penerimaanData = {
          ...requestPenerimaan,
          details: penerimaanDetails,
        };
        const penerimaanResult = await this.penerimaanheaderService.create(
          penerimaanData,
          trx,
        );
        penerimaanNoBukti = penerimaanResult?.newItem?.nobukti;
        if (!penerimaanNoBukti) {
          throw new Error('Gagal membuat pengeluaran: nobukti tidak terbentuk');
        }
        insertData.penerimaan_nobukti = penerimaanNoBukti;
        await trx(this.tableName)
          .where('id', insertedItems[0].id)
          .update({ penerimaan_nobukti: penerimaanNoBukti });
        insertedItems[0].penerimaan_nobukti = penerimaanNoBukti;
      }

      if (data.details.length > 0) {
        const detailsWithNobukti = data.details.map((detail: any) => {
          const {
            nobukti,
            transaksibiaya_nobukti,
            transaksilain_nobukti,
            ...rest
          } = detail;
          return {
            ...rest,
            nobukti: nomorBukti, // Inject nobukti into each detail
            // Baris dari form membawa nobukti pinjaman; baris dari API detail
            // membawa nobukti header ini, jadi kolom aslinya didahulukan.
            pengeluaranemkl_nobukti: detail.pengeluaranemkl_nobukti || nobukti,
            modifiedby: insertData.modifiedby,
          };
        });
        // Pass the updated details with nobukti to the detail creation  service
        await this.penerimaanemkldetailService.create(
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
          postingdari: `ADD PENERIMAAN EMKL HEADER`,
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
      if (error instanceof HttpException) {
        throw error;
      }
      console.error(error);
      throw new InternalServerErrorException(
        'TERJADI KESALAHAN PADA SISTEM. SILAKAN COBA LAGI ATAU HUBUNGI ADMINISTRATOR.',
      );
    }
  }

  // coakredit hanya dikirim form saat lookup PENERIMAAN EMKL dipilih; form Edit
  // tidak mengirimnya, dan detail penerimaan induk jadi tersimpan tanpa COA.
  private async resolveCoaKredit(
    trx: any,
    format: string,
    coakredit?: string | null,
  ): Promise<string> {
    if (coakredit) return coakredit;

    const penerimaanemkl = await trx('penerimaanemkl')
      .select('coakredit')
      .where('format', format)
      .first();
    if (!penerimaanemkl?.coakredit) {
      throw new BadRequestException([
        {
          path: ['format'],
          message: 'COA KREDIT PENERIMAAN EMKL INI BELUM DIATUR',
        },
      ]);
    }
    return penerimaanemkl.coakredit;
  }

  // ─── Query dasar ───────────────────────────────────────────────────────────

  // Tidak ada view vpenerimaanemklheader (berbeda dengan vblheader /
  // vshippinginstructionheader), jadi relasinya dirakit di sini supaya query
  // data, count, dan perhitungan posisi memakai sumber yang persis sama.
  private baseQuery(trx: any) {
    return (
      trx(`${this.tableName} as u`)
        .leftJoin('karyawan as k', 'u.karyawan_id', 'k.id')
        .leftJoin('bank as b', 'u.bank_id', 'b.id')
        .leftJoin('penerimaanemkl as pe', 'u.statusformat', 'pe.format')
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
      'u.nowarkat',
      'u.penerimaan_nobukti',
      'u.pengeluaran_nobukti',
      'u.hutang_nobukti',
      'u.statusformat',
      'pe.nama as statusformat_nama',
      'u.penerimaanemkl_id',
      'u.info',
      'u.modifiedby',
      trx.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      trx.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      // Link dirakit per baris, bukan lewat temp table + STRING_AGG: kuncinya
      // id baris sendiri sehingga tidak ada fan-out, dan temp table lama
      // mendeklarasikan id sebagai integer padahal id sudah bertipe text.
      trx.raw(`
        CASE
          WHEN u.pengeluaran_nobukti IS NULL OR u.pengeluaran_nobukti = '' THEN NULL
          ELSE '<a target="_blank" className="link-color" href="/dashboard/penerimaan' || ${tandatanya} || 'pengeluaran_nobukti=' ||
               u.pengeluaran_nobukti ||
               '"><HighlightWrapper value="' || u.pengeluaran_nobukti || '" /></a>'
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
            inner.orWhere(col, 'ilike', `%${escapeLike(sanitized)}%`);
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
        qb.andWhere(col, 'ilike', `%${escapeLike(value)}%`);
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
        `Simpan penerimaan emkl header ${id} berhasil, tetapi posisi grid pasca-simpan gagal dihitung:`,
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
      console.error('Error to findAll Penerimaan Emkl Header', error);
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
      console.error('Error fetching data penerimaan emkl header by id:', error);
      throw new InternalServerErrorException(
        'Failed to fetch data penerimaan emkl header by id',
      );
    }
  }

  // ─── Export Excel (background job) ─────────────────────────────────────────

  private readonly EXPORT_COLUMNS = [
    'u.nobukti',
    'u.keterangan',
    'u.nowarkat',
    'u.penerimaan_nobukti',
    'u.pengeluaran_nobukti',
    'u.hutang_nobukti',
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
      'LAPORAN PENERIMAAN EMKL',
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
      'NO WARKAT',
      'NO BUKTI PENERIMAAN',
      'NO BUKTI PENGELUARAN',
      'NO BUKTI HUTANG',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    columnWidths: [5, 25, 15, 18, 20, 25, 35, 18, 25, 25, 25, 20, 22, 22],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.nobukti,
      row.tglbukti,
      row.tgljatuhtempo,
      row.bank_nama,
      row.karyawan_nama,
      row.keterangan,
      row.nowarkat,
      row.penerimaan_nobukti,
      row.pengeluaran_nobukti,
      row.hutang_nobukti,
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

    const detailRes = await this.penerimaanemkldetailService.findAll(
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
        judul: 'PENERIMAAN EMKL',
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
        pengembaliankasgantung_nobukti,
        relasi_nama,
        jenisposting_nama,
        coakredit,
        coaproses,
        pengeluaran_nobukti,
        format,
        statusformat_nama,
        coadebet,
        alatbayar_nama,
        penerimaan_nobukti,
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
      ['nobukti', 'keterangan', 'nowarkat'].forEach((field) => {
        if (typeof insertData[field] === 'string') {
          insertData[field] = insertData[field].toUpperCase();
        }
      });
      insertData.tglbukti = formatDateToSQL(String(insertData?.tglbukti)); // Fungsi untuk format
      insertData.tgljatuhtempo = formatDateToSQL(
        String(insertData?.tgljatuhtempo),
      ); // Fungsi untuk format

      const existingData = await trx(this.tableName).where('id', id).first();
      if (!existingData) {
        throw new NotFoundException(
          'DATA PENERIMAAN EMKL HEADER TIDAK DITEMUKAN.',
        );
      }
      const penerimaanData = await trx('penerimaanheader')
        .where('nobukti', existingData.penerimaan_nobukti)
        .first();
      const hasChanges = this.utilsService.hasChanges(insertData, existingData);
      // penerimaan_nobukti & nobukti dibuang dari insertData saat destructure,
      // jadi nilainya HARUS diambil dari baris lama. Memakai
      // insertData.penerimaan_nobukti di sini membuat seluruh rantai posting
      // menerima undefined.
      const penerimaanNobuktiLama = existingData.penerimaan_nobukti;
      const requestPenerimaan = {
        nobukti: penerimaanNobuktiLama,
        tglbukti: insertData.tglbukti,
        keterangan: insertData.keterangan,
        bank_id: insertData.bank_id,
        nowarkat: insertData.nowarkat,
        modifiedby: insertData.modifiedby,
      };

      // Jenis PROSES tidak punya penerimaan induk, jadi tidak ada yang diubah.
      if (penerimaanData) {
        const coaKreditDetail = await this.resolveCoaKredit(
          trx,
          existingData.statusformat,
          coakredit,
        );
        const penerimaanDetails = details.map((detail: any) => {
          const { id, ...rest } = detail;
          return {
            ...rest,
            id: '0',
            coa: coaKreditDetail,
            // FK-nya ke penerimaanemklheader(nobukti): yang benar nobukti header
            // INI, bukan nobukti penerimaan induk.
            penerimaanemklheader_nobukti: existingData.nobukti,
            nobukti: penerimaanNobuktiLama,
            modifiedby: data.modifiedby,
          };
        });

        const payloadPenerimaan = {
          ...requestPenerimaan,
          details: penerimaanDetails,
        };
        await this.penerimaanheaderService.update(
          penerimaanData.id,
          payloadPenerimaan,
          trx,
        );
      }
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
            // Baris dari form membawa nobukti pinjaman; baris dari API detail
            // membawa nobukti header ini, jadi kolom aslinya didahulukan.
            pengeluaranemkl_nobukti:
              detail.pengeluaranemkl_nobukti ||
              (nobukti !== existingData.nobukti ? nobukti : undefined),
            modifiedby: insertData.modifiedby,
          };
        });

        // Pass the updated details with nobukti to the detail creation service
        await this.penerimaanemkldetailService.create(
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
          postingdari: `EDIT PENERIMAAN EMKL HEADER`,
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
      // URUTAN PENTING. penerimaandetail menunjuk nobukti header ini lewat
      // FK tanpa ON DELETE, jadi penerimaan induk harus dihapus lebih dulu;
      // menghapus header dulu selalu ditolak Postgres (23503).
      const existingData = await trx(this.tableName)
        .select('penerimaan_nobukti')
        .where('id', id)
        .first();

      if (existingData?.penerimaan_nobukti) {
        const dataPenerimaan = await trx('penerimaanheader')
          .where('nobukti', existingData.penerimaan_nobukti)
          .first();
        if (dataPenerimaan) {
          // FK-nya saling silang: header ini menunjuk penerimaanheader,
          // sementara penerimaandetail menunjuk nobukti header ini. Tautannya
          // dilepas dulu supaya salah satu sisi bisa dihapus.
          await trx(this.tableName)
            .where('id', id)
            .update({ penerimaan_nobukti: null });
          await this.penerimaanheaderService.delete(
            dataPenerimaan.id,
            trx,
            modifiedby,
          );
        }
      }

      const deletedDataDetail = await this.utilsService.lockAndDestroy(
        id,
        'penerimaanemkldetail',
        'penerimaanemklheader_id',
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
            namatabel: 'penerimaanemkldetail',
            postingdari: 'DELETE PENERIMAAN EMKL DETAIL',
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
          postingdari: 'DELETE PENERIMAAN EMKL HEADER',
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
    worksheet.getCell('A2').value = 'LAPORAN PENERIMAAN EMKL';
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
      const detailRes = await this.penerimaanemkldetailService.findAll(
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

  async getPenerimaan(dari: any, sampai: any, trx: any) {
    try {
      const tglDariFormatted = formatDateToSQL(dari);
      const tglSampaiFormatted = formatDateToSQL(sampai);
      const temp = 'temp_' + Math.random().toString(36).substring(2, 8);

      // Membuat tabel sementara
      await trx.schema.createTable(temp, (t) => {
        t.string('nobukti');
        t.date('tglbukti');
        t.bigInteger('sisa').nullable();
        t.bigInteger('sudah_dibayar').nullable();
        t.bigInteger('jumlahpinjaman').nullable();
        t.text('keterangan').nullable();
        t.string('transaksilain_nobukti').nullable();
        t.string('transaksibiaya_nobukti').nullable();
        t.bigInteger('dpp').nullable();
        t.string('coadebet').nullable();
        t.string('coadebet_text').nullable();
      });

      // Menyisipkan data ke dalam tabel sementara
      await trx(temp).insert(
        trx
          .select(
            'ped.nobukti',
            trx.raw('CAST(pgh.tglbukti AS DATE) AS tglbukti'),
            trx.raw(`
              CASE 
                WHEN pe.nilaiprosespengeluaran = (SELECT id FROM parameter WHERE grp = 'NILAI PROSES' AND text = 'NEGATIF' LIMIT 1) THEN
                  -1 * (
                    COALESCE(
                      (SELECT SUM(ped_inner.nominal) FROM penerimaanemkldetail AS ped_inner WHERE ped_inner.nobukti = ped.nobukti),
                      0
                    ) - 
                    COALESCE(
                      (SELECT SUM(pd.nominal) FROM pengeluaranemkldetail AS pd WHERE pd.penerimaanemkl_nobukti = ped.nobukti),
                      0
                    )
                  )
                ELSE
                  COALESCE(
                    (SELECT SUM(ped_inner.nominal) FROM penerimaanemkldetail AS ped_inner WHERE ped_inner.nobukti = ped.nobukti),
                    0
                  ) - 
                  COALESCE(
                    (SELECT SUM(pd.nominal) FROM pengeluaranemkldetail AS pd WHERE pd.penerimaanemkl_nobukti = ped.nobukti),
                    0
                  )
              END AS sisa
            `),
            trx.raw(`
              CASE 
                WHEN pe.nilaiprosespengeluaran = (SELECT id FROM parameter WHERE grp = 'NILAI PROSES' AND text = 'NEGATIF' LIMIT 1) THEN
                  -1 * COALESCE(
                    (SELECT SUM(pd.nominal) FROM pengeluaranemkldetail AS pd WHERE pd.penerimaanemkl_nobukti = ped.nobukti),
                    0
                  )
                ELSE
                  COALESCE(
                    (SELECT SUM(pd.nominal) FROM pengeluaranemkldetail AS pd WHERE pd.penerimaanemkl_nobukti = ped.nobukti),
                    0
                  )
              END AS sudah_dibayar
            `),
            trx.raw(`
              CASE 
                WHEN pe.nilaiprosespengeluaran = (SELECT id FROM parameter WHERE grp = 'NILAI PROSES' AND text = 'NEGATIF' LIMIT 1) THEN
                  -1 * COALESCE(
                    (SELECT SUM(ped_inner.nominal) FROM penerimaanemkldetail AS ped_inner WHERE ped_inner.nobukti = pgh.nobukti),
                    0
                  )
                ELSE
                  COALESCE(
                    (SELECT SUM(ped_inner.nominal) FROM penerimaanemkldetail AS ped_inner WHERE ped_inner.nobukti = pgh.nobukti),
                    0
                  )
              END AS jumlahpinjaman
            `),
            trx.raw('MAX(ped.keterangan) AS keterangan'),
            'pged.transaksilain_nobukti as transaksilain_nobukti',
            'pged.transaksibiaya_nobukti as transaksibiaya_nobukti',
            'pged.dpp as dpp',
            'pged.coadebet as coadebet',
            'ap.keterangancoa as coadebet_text',
          )
          .from('penerimaanemkldetail as ped')
          .leftJoin(
            'penerimaanemklheader as pgh',
            'pgh.id',
            'ped.penerimaanemklheader_id',
          )
          .leftJoin('penerimaanemkl as pe', 'pe.id', 'pgh.penerimaanemkl_id')
          .leftJoin(
            'penerimaandetail as pged',
            'pgh.penerimaan_nobukti',
            'pged.nobukti',
          )
          .leftJoin('akunpusat as ap', 'ap.coa', 'pged.coadebet')
          .whereBetween('pgh.tglbukti', [tglDariFormatted, tglSampaiFormatted])
          .groupBy(
            'ped.nobukti',
            'pgh.tglbukti',
            'pgh.nobukti',
            'pged.nobukti',
            'pged.transaksilain_nobukti',
            'pged.transaksibiaya_nobukti',
            'pged.dpp',
            'pged.coadebet',
            'ap.keterangancoa',
            'pe.nilaiprosespengeluaran', // Tambahkan ke GROUP BY
          )
          .orderBy('pgh.tglbukti', 'asc')
          .orderBy('ped.nobukti', 'asc'),
      );

      // Mengambil data dari tabel sementara
      const result = trx
        .select(
          trx.raw(`row_number() OVER (ORDER BY ??) as id`, [`${temp}.nobukti`]),
          trx.raw(`TO_CHAR(${temp}.tglbukti, 'DD-MM-YYYY') as tglbukti`),
          `${temp}.nobukti`,
          `${temp}.sisa`,
          `${temp}.sudah_dibayar`,
          `${temp}.jumlahpinjaman`,
          `${temp}.keterangan as keterangan`,
          `${temp}.transaksilain_nobukti as transaksilain_nobukti`,
          `${temp}.transaksibiaya_nobukti as transaksibiaya_nobukti`,
          `${temp}.coadebet_text as coadebet_text`,
          `${temp}.dpp as dpp`,
          `${temp}.coadebet as coadebet`,
        )
        .from(`${temp}`)
        .where(function () {
          this.whereRaw(`${temp}.sisa != 0`).orWhereRaw(`${temp}.sisa is null`);
        });

      return result;
    } catch (error) {
      console.error('Error fetching data:', error);
      throw new Error('Failed to fetch data');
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
        // nobukti header dipakai lewat FK oleh penerimaandetail
        // (penerimaanemklheader_nobukti) dan pengeluaranemkldetail
        // (penerimaanemkl_nobukti), keduanya ON DELETE NO ACTION. Tanpa
        // penjagaan ini DELETE-nya ditolak Postgres (23503) dan user cuma
        // melihat 500 tanpa tahu sebabnya.
        const data = await trx(this.tableName)
          .select('nobukti', 'penerimaan_nobukti')
          .where('id', value)
          .first();

        if (!data?.nobukti) {
          return { status: 'success', message: 'Data aman untuk dihapus.' };
        }

        // penerimaandetail dari penerimaan induk header INI ikut terhapus
        // bersama headernya, jadi bukan penghalang — kalau ikut dihitung,
        // setiap baris baru langsung jadi "tidak boleh dihapus".
        const dipakaiPenerimaan = await trx('penerimaandetail')
          .where('penerimaanemklheader_nobukti', data.nobukti)
          .modify((qb: any) => {
            if (data.penerimaan_nobukti) {
              qb.whereNot('nobukti', data.penerimaan_nobukti);
            }
          })
          .first();
        if (dipakaiPenerimaan) {
          return {
            tableName: 'penerimaandetail',
            fieldName: 'penerimaanemklheader_nobukti',
            fieldValue: data.nobukti,
            status: 'failed',
            message: `Data ini tidak diizinkan untuk dihapus.`,
          };
        }

        return await this.globalService.checkUsed(
          'pengeluaranemkldetail',
          'penerimaanemkl_nobukti',
          data.nobukti,
          trx,
        );
      }
    } catch (error) {
      console.error('Error di checkValidasi:', error);
      throw new InternalServerErrorException('Failed to check validation');
    }
  }
}
