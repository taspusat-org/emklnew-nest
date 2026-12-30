import {
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FindAllParams } from 'src/common/interfaces/all.interface';
import { RedisService } from 'src/common/redis/redis.service';
import {
  calculateItemIndex,
  formatDateToSQL,
  getFetchedPages,
  UtilsService,
  uuidV7,
  escapeLike,
} from 'src/utils/utils.service';
import { toNumber } from 'src/utils/field-helpers';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { LocksService } from '../locks/locks.service';
import { Knex } from 'knex';

// Angka opsional yang dikosongkan disimpan NULL, bukan 0.
const numberOrNull = (value: any) =>
  String(value ?? '').trim() === '' ? null : toNumber(value);

@Injectable()
export class ShipperprospekService {
  private readonly logger = new Logger(ShipperprospekService.name);
  // Nama tabel — dipakai untuk query SQL, redis key & logtrail namatabel.
  // Frontend membaca redis `shipperprospek-page-<n>`, jadi JANGAN diubah.
  private readonly tableName = 'shipperprospek';
  // SEMUA pembacaan lewat view ini — nama marketing, nama shipper induk, serta
  // text & memo status aktif sudah ikut di dalamnya, jadi service tidak
  // merakit join-nya sendiri. Tulis (insert/update/delete) tetap ke tableName.
  private readonly viewName = 'vshipperprospek';

  constructor(
    // Wrapper RedisService (BUKAN raw 'REDIS_CLIENT'): set/get/del dibungkus
    // try/catch → cache bersifat best-effort, Redis mati tidak menggagalkan
    // SIMPAN.
    private readonly redisService: RedisService,
    private readonly utilsService: UtilsService,
    private readonly locksService: LocksService,
    private readonly logTrailService: LogtrailService,
  ) {}

  // Kolom yang di-uppercase saat simpan. *_id dan statusaktif TIDAK ikut:
  // isinya id parameter/marketing/shipper (varchar UUID), casing-nya harus utuh.
  private static readonly UPPERCASE_FIELDS = [
    'kodeprospek',
    'namashipperprospek',
    'namashipper',
    'npwp',
    'nik',
    'npwpnik',
    'nitku',
    'alamatfakturpajak',
    'alamatkantor',
    'namapemilik',
    'telp',
    'fax',
    'email',
    'website',
    'contactperson',
    'notelp',
    'prosedurpenagihan',
    'syaratpenagihan',
    'pickeuangan',
    'notelpkeuangan',
    'latarbelakangkepemilikankantor',
    'jenisusaha',
    'volumeperbulan',
    'kompetitor',
    'referensi',
    'usercabang',
    'initial',
    'tipe',
    'transferdari',
    'atasnama',
    'norekening',
    'bank',
    'keterangan',
  ];

  // Kolom lookup: dicari lewat teks hasil join (<kolom>_text), bukan id UUID.
  private static readonly LOOKUP_FIELDS: Record<string, string> = {
    marketing_id: 'marketing_id_text',
    parentshipper_id: 'parentshipper_id_text',
    statusaktif: 'statusaktif_text',
  };

  private static readonly DATE_FIELDS = ['created_at', 'updated_at'];
  private static readonly DATE_ONLY_FIELDS = ['tgltransfer'];
  private static readonly NUMBER_FIELDS = ['creditterm', 'nominalplafon'];

  // Deteksi pelanggaran FOREIGN KEY. shipperprospek punya FK ke marketing dan
  // ke parameter (statusaktif). Tanpa ini, FK violation jadi 500 generik.
  private isForeignKeyError(error: any): boolean {
    return (
      error?.code === '23503' ||
      error?.number === 547 ||
      error?.originalError?.info?.number === 547 ||
      /foreign key constraint|REFERENCE constraint|conflicted with the .*constraint/i.test(
        error?.message ?? '',
      )
    );
  }

  // Satu pintu baca: findAll, count, dan perhitungan posisi memakai builder
  // yang sama supaya filter & sort-nya tidak pernah berbeda.
  private baseQuery(trx: any) {
    return trx(`${this.viewName} as u`);
  }

  private applyFilters(
    qb: any,
    filters: Record<string, any>,
    search?: string,
  ): void {
    const excludeSearchKeys: string[] = [];

    const searchFields = Object.keys(filters || {}).filter(
      (k) => !excludeSearchKeys.includes(k),
    );
    const dateFields = ShipperprospekService.DATE_FIELDS;
    const dateOnlyFields = ShipperprospekService.DATE_ONLY_FIELDS;
    const numberFields = ShipperprospekService.NUMBER_FIELDS;
    const lookupFields = ShipperprospekService.LOOKUP_FIELDS;

    if (search && filters && Object.keys(filters).length > 0) {
      const sanitizedValue = String(search).trim();
      qb.where((query) => {
        searchFields.forEach((field) => {
          if (dateFields.includes(field)) {
            // pakai query, bukan qb — statement yang ditambahkan ke qb saat
            // callback grup dievaluasi tidak ikut ter-compile (hilang diam-diam)
            query.orWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
              field,
              `%${escapeLike(sanitizedValue)}%`,
            ]);
          } else if (dateOnlyFields.includes(field)) {
            query.orWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY') ILIKE ?", [
              field,
              `%${escapeLike(sanitizedValue)}%`,
            ]);
          } else if (numberFields.includes(field)) {
            query.orWhereRaw('u.??::text ILIKE ?', [
              field,
              `%${escapeLike(sanitizedValue)}%`,
            ]);
          } else if (lookupFields[field]) {
            // Cari berdasarkan teks hasil join, bukan id UUID.
            query.orWhere(
              `u.${lookupFields[field]}`,
              'ilike',
              `%${escapeLike(sanitizedValue)}%`,
            );
          } else {
            query.orWhere(
              `u.${field}`,
              'ilike',
              `%${escapeLike(sanitizedValue)}%`,
            );
          }
        });
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      if (excludeSearchKeys.includes(key)) return;
      if (rawValue === null || rawValue === undefined || rawValue === '')
        return;

      const sanitizedValue = String(rawValue);
      if (dateFields.includes(key)) {
        qb.andWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
          key,
          `%${escapeLike(sanitizedValue)}%`,
        ]);
      } else if (dateOnlyFields.includes(key)) {
        qb.andWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY') ILIKE ?", [
          key,
          `%${escapeLike(sanitizedValue)}%`,
        ]);
      } else if (numberFields.includes(key)) {
        qb.andWhereRaw('u.??::text ILIKE ?', [
          key,
          `%${escapeLike(sanitizedValue)}%`,
        ]);
      } else if (key === 'statusaktif') {
        // Filter status aktif memakai id parameter (exact match) — nilainya
        // datang dari lookup, bukan ketikan bebas.
        qb.andWhere('u.statusaktif', sanitizedValue);
      } else if (lookupFields[key]) {
        // marketing & shipper induk difilter lewat teks: kolomnya di grid
        // menampilkan nama, jadi yang diketik user adalah nama.
        qb.andWhere(
          `u.${lookupFields[key]}`,
          'ilike',
          `%${escapeLike(sanitizedValue)}%`,
        );
      } else {
        qb.andWhere(`u.${key}`, 'ilike', `%${escapeLike(sanitizedValue)}%`);
      }
    });
  }

  private buildInsertData(dto: any, uuid?: string): Record<string, any> {
    const data: Record<string, any> = {
      id: uuid ? uuid : dto.id, // id (uuidV7)
      marketing_id: dto.marketing_id || null,
      parentshipper_id: dto.parentshipper_id || null,
      creditterm: numberOrNull(dto.creditterm),
      nominalplafon: numberOrNull(dto.nominalplafon),
      tgltransfer: formatDateToSQL(dto.tgltransfer),
      statusaktif: dto.statusaktif,
      info: dto.info ?? null,
      modifiedby: dto.modifiedby,
      created_at: dto.created_at || this.utilsService.getTime(),
      updated_at: dto.updated_at || this.utilsService.getTime(),
    };

    ShipperprospekService.UPPERCASE_FIELDS.forEach((field) => {
      data[field] = dto[field] ? String(dto[field]).toUpperCase() : null;
    });

    return data;
  }

  /**
   * Kolom & arah urut yang dipakai perhitungan posisi. Harus sama persis
   * dengan findAll: kolom lookup diurutkan lewat teks hasil join, bukan id.
   */
  private resolvePositionOrder(
    sortBy: string,
    sortDirection: string,
  ): { col: string; dir: 'asc' | 'desc' } {
    const dir = sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
    const mapped = ShipperprospekService.LOOKUP_FIELDS[sortBy];
    return { col: mapped ?? sortBy, dir };
  }

  /**
   * Predikat "baris ini dan semua yang ada DI ATASNYA" untuk menghitung posisi.
   *
   * Harus mencerminkan urutan findAll PERSIS, termasuk tiebreaker `id`:
   * membandingkan kolom urut saja menaruh baris di UJUNG blok kembarnya —
   * fokus setelah simpan lalu meleset sejauh jumlah kembarannya.
   *
   * NULL ikut aturan PostgreSQL: ASC menaruhnya paling bawah, DESC paling atas.
   */
  private posisiPredikat(
    qb: any,
    col: string,
    dir: 'asc' | 'desc',
    nilaiNull: boolean,
    nilai: () => any,
    id: string,
  ): void {
    const sebelum = dir === 'desc' ? '>' : '<';

    if (nilaiNull) {
      // Baris NULL: di ASC semua baris berisi ada di atasnya, di DESC tidak.
      if (dir === 'asc') qb.whereNotNull(col);
      qb.orWhere((q: any) => q.whereNull(col).andWhere('u.id', '<=', id));
      return;
    }

    qb.where(col, sebelum, nilai()).orWhere((q: any) =>
      q.where(col, '=', nilai()).andWhere('u.id', '<=', id),
    );
    // DESC: baris NULL ada di ATAS baris berisi, jadi ikut dihitung.
    if (dir === 'desc') qb.orWhereNull(col);
  }

  /**
   * Nilai kolom urut untuk satu baris, sebagai SUBQUERY — bukan nilai yang
   * dibawa bolak-balik lewat JS.
   *
   * `created_at`/`updated_at`/`tgltransfer` bertipe timestamptz: driver
   * memulangkannya sebagai Date (mikrodetik terpotong) dan knex mengirimnya
   * kembali sebagai teks tanpa offset, yang ditafsirkan pakai TimeZone server.
   * Jadi `kolom = nilai` tidak pernah cocok, blok kembarnya tidak ikut
   * terhitung, dan tiap edit mendarat di halaman yang sama terus.
   */
  private nilaiPosisi(trx: any, col: string, id: string) {
    return this.baseQuery(trx)
      .select({ v: trx.raw(`u.${col}`) })
      .where('u.id', id)
      .limit(1);
  }

  /** Posisi baris `id` pada urutan & filter yang sedang aktif di grid. */
  private async hitungPosisi(
    trx: any,
    existingData: any,
    sortBy: string,
    sortDirection: string,
    filters: any,
    search: any,
  ): Promise<number> {
    const { col: posCol, dir: posDir } = this.resolvePositionOrder(
      sortBy,
      sortDirection,
    );

    const resultposition = await this.baseQuery(trx)
      .count('* as posisi')
      .where((qb) =>
        this.posisiPredikat(
          qb,
          posCol,
          posDir,
          existingData[posCol] === null || existingData[posCol] === undefined,
          () => this.nilaiPosisi(trx, posCol, existingData.id),
          existingData.id,
        ),
      )
      .modify((qb) => this.applyFilters(qb, filters, search))
      .first();

    return Number(resultposition?.posisi ?? 0);
  }

  /**
   * Window halaman di sekitar `pageNumber` + potongan per halaman, persis
   * seperti yang dibaca grid lazy load setelah simpan.
   */
  private async buildWindow(
    trx: any,
    posisi: number,
    totalItems: number,
    limit: number,
    sortBy: string,
    sortDirection: string,
    filters: any,
    search: any,
  ) {
    const pageNumber = Math.ceil(posisi / limit);
    const totalPages = Math.ceil(totalItems / limit);
    const fetchedPages = getFetchedPages(pageNumber, totalPages);

    const startPage = fetchedPages[0];
    const endPage = fetchedPages[fetchedPages.length - 1];
    const customOffset = (startPage - 1) * limit;
    const totalDataNeeded = (endPage - startPage + 1) * limit;

    // Fetch sekali, split di memory
    const result = await this.findAll(
      {
        search: search || '',
        filters: filters || {},
        pagination: { page: startPage, limit: totalDataNeeded, customOffset },
        sort: {
          sortBy,
          sortDirection: String(sortDirection).toLowerCase() as 'asc' | 'desc',
        },
        isLookUp: false,
        useCustomOffset: true,
      },
      trx,
    );

    const allFetchedData = result?.data ?? [];
    const pagedData: Record<number, any[]> = {};
    let dataIndex = 0;
    fetchedPages.forEach((pageNum) => {
      pagedData[pageNum] = allFetchedData.slice(dataIndex, dataIndex + limit);
      dataIndex += limit;
    });

    const itemIndex = calculateItemIndex(Number(posisi), fetchedPages, limit);

    // Cache halaman ini cuma titipan: tidak ada pembaca `<tabel>-page-<n>` di
    // backend, grid memakai `pagedData` dari respons ini. Tanpa try/catch,
    // Redis yang menolak tulis (mis. MISCONF saat bgsave gagal) menggagalkan
    // SIMPAN yang sudah berhasil dan me-rollback transaksinya.
    try {
      await this.redisService.set(
        `${this.tableName}-page-${pageNumber}`,
        JSON.stringify(allFetchedData),
      );
    } catch (error) {
      console.error('Gagal menulis cache halaman grid (diabaikan):', error);
    }

    return {
      itemIndex: itemIndex.zeroBasedIndex,
      pageNumber,
      fetchedPages,
      pagedData,
    };
  }

  async create(createShipperprospekDto: any, trx: any) {
    try {
      const {
        sortBy = 'namashipperprospek',
        sortDirection = 'asc',
        filters,
        search,
        limit,
      } = createShipperprospekDto;

      const uuid = await uuidV7(trx);

      const insertData = this.buildInsertData(createShipperprospekDto, uuid);
      await trx(this.tableName).insert(insertData);
      // id varchar UUID (bukan auto-increment) → orderBy('id','desc').first()
      // TIDAK mengembalikan baris baru. Ambil langsung by uuid, dari view
      // supaya kolom turunannya ikut.
      const newItem = await trx(this.viewName).where('id', uuid).first();

      const existingData = await this.baseQuery(trx)
        .select('u.*')
        .where('u.id', uuid)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();

      // totalItems selalu dihitung dengan filter yang sama seperti grid
      const totalRecords = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      const totalItems = Number(totalRecords?.total ?? 0);

      const posisi = existingData
        ? await this.hitungPosisi(
            trx,
            existingData,
            sortBy,
            sortDirection,
            filters,
            search,
          )
        : 1;

      const window = await this.buildWindow(
        trx,
        posisi,
        totalItems,
        limit,
        sortBy,
        sortDirection,
        filters,
        search,
      );

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD SHIPPER PROSPEK',
          idtrans: newItem.id,
          nobuktitrans: newItem.id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: newItem.modifiedby,
        },
        trx,
      );

      return {
        newItem,
        itemIndex: window.itemIndex,
        pageNumber: window.pageNumber,
        fetchedPages: window.fetchedPages,
        pagedData: window.pagedData,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (this.isForeignKeyError(error)) {
        throw new ConflictException(
          'Marketing atau Status Aktif yang dipilih tidak valid.',
        );
      }
      throw new Error(`Error creating shipper prospek: ${error.message}`);
    }
  }

  async findAll(
    {
      search,
      filters,
      pagination,
      sort,
      isLookUp,
      useCustomOffset,
    }: FindAllParams,
    trx: Knex.Transaction,
  ) {
    try {
      const { page = 1, limit = 0, customOffset } = pagination ?? {};

      const sortBy = sort?.sortBy || 'namashipperprospek';
      const sortDirection =
        sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
      const safeFilters = filters || {};

      // Count dengan filter yang sama — kalau tidak, totalPages salah saat
      // filtering dan grid lazy load meminta halaman yang tidak ada.
      const countResult = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, safeFilters, search))
        .first();
      const total = Number(countResult?.total ?? 0);

      // Lookup dengan data banyak tidak dikirimi barisnya: frontend otomatis
      // pindah ke pencarian server-side.
      if (isLookUp && total > 500) {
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

      const query = this.baseQuery(trx).select(this.selectColumns(trx));

      query.modify((qb) => this.applyFilters(qb, safeFilters, search));

      const { col: orderCol, dir: orderDir } = this.resolvePositionOrder(
        sortBy,
        sortDirection,
      );
      query.orderBy(`u.${orderCol}`, orderDir);
      // Tiebreaker: nama bisa kembar. Tanpa urutan total, offset/limit bisa
      // memulangkan baris yang SAMA di dua halaman — grid lazy load lalu
      // merakit dua baris berkunci sama dan satu baris lain hilang diam-diam.
      if (orderCol !== 'id') {
        query.orderBy('u.id', 'asc');
      }

      const offset =
        useCustomOffset === true && customOffset !== undefined
          ? customOffset
          : (page - 1) * limit;

      if (limit > 0) {
        query.offset(offset).limit(limit);
      }

      const data = await query;
      const totalPages = Math.ceil(total / limit);
      const responseType = total > 500 ? 'json' : 'local';

      return {
        data,
        type: responseType,
        total,
        pagination: {
          currentPage: Number(page),
          totalPages,
          totalItems: total,
          itemsPerPage: limit,
        },
      };
    } catch (error) {
      this.logger.error('Error fetching shipper prospek data', error?.stack);
      throw new InternalServerErrorException(
        'GAGAL MENGAMBIL DATA SHIPPER PROSPEK.',
      );
    }
  }

  /**
   * Kolom yang dibaca grid, form, laporan & export. Satu tempat supaya
   * findAll / buildExportQuery tidak pernah berbeda bentuk.
   */
  private selectColumns(db: any) {
    return [
      'u.id as id',
      'u.marketing_id',
      'u.marketing_id_text',
      'u.kodeprospek',
      'u.namashipperprospek',
      'u.parentshipper_id',
      'u.parentshipper_id_text',
      'u.namashipper',
      'u.npwp',
      'u.nik',
      'u.npwpnik',
      'u.nitku',
      'u.alamatfakturpajak',
      'u.alamatkantor',
      'u.namapemilik',
      'u.telp',
      'u.fax',
      'u.email',
      'u.website',
      'u.contactperson',
      'u.notelp',
      'u.creditterm',
      'u.prosedurpenagihan',
      'u.syaratpenagihan',
      'u.pickeuangan',
      'u.notelpkeuangan',
      'u.latarbelakangkepemilikankantor',
      'u.jenisusaha',
      'u.volumeperbulan',
      'u.kompetitor',
      'u.referensi',
      'u.usercabang',
      db.raw("TO_CHAR(u.tgltransfer, 'DD-MM-YYYY') as tgltransfer"),
      'u.nominalplafon',
      'u.initial',
      'u.tipe',
      'u.transferdari',
      'u.atasnama',
      'u.norekening',
      'u.bank',
      'u.keterangan',
      'u.statusaktif',
      'u.statusaktif_text',
      'u.statusaktif_memo',
      'u.info',
      'u.modifiedby',
      db.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
      db.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      // Alias yang dibaca komponen lookup bawaan (text/memo generik).
      'u.statusaktif_text as text',
      'u.statusaktif_memo as memo',
    ];
  }

  /**
   * Query baris laporan/export: kolom & urutannya sama dengan findAll supaya
   * LaporanShipperProspek.mrt menerima bentuk data yang sama dengan grid.
   */
  buildExportQuery(
    {
      search,
      filters,
      sort,
    }: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    db: any,
  ) {
    const safeFilters = filters || {};
    const sortBy = sort?.sortBy || 'namashipperprospek';
    const sortDirection =
      sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

    const query = this.baseQuery(db)
      .select(this.selectColumns(db))
      .modify((qb: any) => this.applyFilters(qb, safeFilters, search));

    const { col: orderCol, dir: orderDir } = this.resolvePositionOrder(
      sortBy,
      sortDirection,
    );
    query.orderBy(`u.${orderCol}`, orderDir);
    if (orderCol !== 'id') {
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
      .modify((qb: any) => this.applyFilters(qb, filters || {}, search))
      .first();

    return Number(result?.total ?? 0);
  }

  /** Definisi sheet export — dipakai jalur background (streaming). */
  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN SHIPPER PROSPEK',
      'Data Export',
    ],
    headers: [
      'NO.',
      'KODE PROSPEK',
      'NAMA CALON PELANGGAN',
      'MARKETING',
      'PARENTSHIPPER',
      'NAMA SHIPPER',
      'NPWP',
      'NIK',
      'ALAMAT KANTOR',
      'NAMA PEMILIK',
      'TELP',
      'FAX',
      'EMAIL',
      'WEBSITE',
      'CONTACT PERSON',
      'NO. TELP',
      'CREDIT TERM',
      'JENIS USAHA',
      'VOLUME PER BULAN',
      'KOMPETITOR',
      'REFERENSI',
      'TGL TRANSFER',
      'NOMINAL PLAFON',
      'BANK',
      'NO. REKENING',
      'ATAS NAMA',
      'KETERANGAN',
      'STATUS AKTIF',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    // Mode streaming tidak bisa auto-fit, jadi lebarnya ditetapkan di sini.
    columnWidths: [
      5, 18, 35, 25, 30, 30, 22, 22, 40, 25, 18, 18, 25, 22, 25, 18, 12, 25, 18,
      22, 22, 14, 18, 20, 22, 25, 30, 14, 18, 22, 22,
    ],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.kodeprospek,
      row.namashipperprospek,
      row.marketing_id_text,
      row.parentshipper_id_text,
      row.namashipper,
      row.npwp,
      row.nik,
      row.alamatkantor,
      row.namapemilik,
      row.telp,
      row.fax,
      row.email,
      row.website,
      row.contactperson,
      row.notelp,
      row.creditterm,
      row.jenisusaha,
      row.volumeperbulan,
      row.kompetitor,
      row.referensi,
      row.tgltransfer,
      row.nominalplafon,
      row.bank,
      row.norekening,
      row.atasnama,
      row.keterangan,
      row.statusaktif_text,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  /**
   * Data LaporanShipperProspek.mrt: baris yang lolos filter & sort grid,
   * ditambah kolom cetak yang dibaca bagian header template.
   */
  async loadReportData(
    params: Pick<FindAllParams, 'search' | 'filters' | 'sort'>,
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: any,
  ) {
    const rows = await this.buildExportQuery(params, db);

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return rows.map((row: any) => ({
      ...row,
      judullaporan: judullaporan ?? 'Laporan Shipper Prospek',
      usercetak: username,
      tglcetak,
      judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  async getById(id: string, trx: any) {
    try {
      const result = await trx(this.viewName).where('id', id).first();

      if (!result) {
        throw new Error('Data not found');
      }

      return result;
    } catch (error) {
      console.error('Error fetching data by id:', error);
      throw new Error('Failed to fetch data by id');
    }
  }

  async update(id: string, data: any, trx: any) {
    try {
      const existedData = await trx(this.tableName).where('id', id).first();

      if (!existedData) {
        throw new NotFoundException('DATA SHIPPER PROSPEK TIDAK DITEMUKAN.');
      }

      const {
        sortBy = 'namashipperprospek',
        sortDirection = 'asc',
        filters,
        search,
        limit,
      } = data;

      // Payload update dibangun dari builder yang sama dengan create, lalu
      // id & created_at dibuang: menulis created_at setiap edit akan mereset
      // tanggal dibuat.
      const insertData = this.buildInsertData(data, id);
      delete insertData.id;
      delete insertData.created_at;
      delete insertData.updated_at;

      const hasChanges = this.utilsService.hasChanges(insertData, existedData);

      if (hasChanges) {
        insertData.updated_at = this.utilsService.getTime();
        await trx(this.tableName).where('id', id).update(insertData);
      }

      // Baris yang SUDAH diperbarui, dibaca ulang dari view — tanpa filter
      // supaya tetap ketemu walau hasil edit tidak lagi cocok dengan filter.
      const updatedItem = await trx(this.viewName).where('id', id).first();

      const existingData = await this.baseQuery(trx)
        .select('u.*')
        .where('u.id', id)
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();

      const totalRecords = await this.baseQuery(trx)
        .count('u.id as total')
        .modify((qb) => this.applyFilters(qb, filters, search))
        .first();
      const totalItems = Number(totalRecords?.total ?? 0);

      const posisi = existingData
        ? await this.hitungPosisi(
            trx,
            existingData,
            sortBy,
            sortDirection,
            filters,
            search,
          )
        : 1;

      const window = await this.buildWindow(
        trx,
        posisi,
        totalItems,
        limit,
        sortBy,
        sortDirection,
        filters,
        search,
      );

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'EDIT SHIPPER PROSPEK',
          idtrans: id,
          nobuktitrans: id,
          aksi: 'EDIT',
          datajson: JSON.stringify(updatedItem),
          modifiedby: data.modifiedby,
        },
        trx,
      );

      return {
        updatedItem,
        itemIndex: window.itemIndex < 0 ? 0 : window.itemIndex,
        pageNumber: window.pageNumber,
        fetchedPages: window.fetchedPages,
        pagedData: window.pagedData,
      };
    } catch (error) {
      console.error('Error updating shipper prospek:', error);
      if (error instanceof HttpException) throw error;
      if (this.isForeignKeyError(error)) {
        throw new ConflictException(
          'Marketing atau Status Aktif yang dipilih tidak valid.',
        );
      }
      throw new Error('SHIPPER PROSPEK GAGAL DISIMPAN. SILAKAN COBA LAGI.');
    }
  }

  async delete(id: string, trx: any, modifiedby: string) {
    try {
      // lockAndDestroy memulangkan `true` (bukan error) saat baris tidak ada.
      const existing = await trx(this.tableName).where('id', id).first();
      if (!existing) {
        throw new NotFoundException('DATA SHIPPER PROSPEK TIDAK DITEMUKAN.');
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
          postingdari: 'DELETE SHIPPER PROSPEK',
          idtrans: deletedData.id,
          nobuktitrans: deletedData.id,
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
      if (this.isForeignKeyError(error)) {
        throw new ConflictException(
          'Shipper prospek tidak dapat dihapus karena sudah digunakan pada transaksi lain.',
        );
      }
      throw new InternalServerErrorException(
        'SHIPPER PROSPEK GAGAL DIHAPUS. SILAKAN COBA LAGI.',
      );
    }
  }

  async checkValidasi(aksi: string, value: any, editedby: any, trx: any) {
    try {
      if (aksi === 'EDIT') {
        return await this.locksService.forceEdit(
          this.tableName,
          value,
          editedby,
          trx,
        );
      }

      // Tidak ada tabel lain yang ber-FK ke shipperprospek (relasinya satu arah:
      // shipperprospek -> marketing / parameter / shipper), jadi DELETE tidak
      // punya pemakaian yang perlu dicek. Bentuk balasan disamakan dengan
      // checkUsed supaya frontend tidak perlu cabang sendiri.
      return { status: 'success', message: 'Data aman untuk dihapus.' };
    } catch (error) {
      console.error('Error di checkValidasi:', error);
      throw new InternalServerErrorException('Failed to check validation');
    }
  }
}
