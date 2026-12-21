import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CreateUserroleDto } from './dto/create-userrole.dto';
import { UpdateUserroleDto } from './dto/update-userrole.dto';
import { dbMssql } from 'src/common/utils/db';
import { escapeLike, uuidV7, UtilsService } from 'src/utils/utils.service';
import { LogtrailService } from 'src/common/logtrail/logtrail.service';
import { FindAllParams } from 'src/common/interfaces/all.interface';

@Injectable()
export class UserroleService {
  constructor(
    private readonly utilsService: UtilsService,
    private readonly logTrailService: LogtrailService,
  ) {}
  private readonly logger = new Logger(UserroleService.name);

  // Tabel dasar untuk TULIS, view untuk BACA (lihat sql/views/userrole.sql).
  private readonly tableName: string = 'userrole';
  private readonly viewName: string = 'vuserrole';

  private baseQuery(trx: any) {
    return trx(`${this.viewName} as u`);
  }

  /** Nama kolom grid -> kolom view. */
  private columnFor(key: string): string {
    switch (key) {
      case 'id':
      case 'rolename':
        return 'u.rolename';
      case 'username':
        return 'u.user_username';
      default:
        return `u.${key}`;
    }
  }

  /**
   * Kolom yang disapu search global kalau pemanggil tidak mengirim filter
   * per kolom. Grid selalu mengirim objek filter lengkap, tapi cetak & export
   * tidak — tanpa daftar ini `search` lolos tanpa efek (dulu: kirim search,
   * dapat semua baris).
   */
  private static readonly SEARCH_FIELDS_DEFAULT = [
    'rolename',
    'username',
    'user_nama',
    'statusaktif_text',
    'modifiedby',
    'created_at',
    'updated_at',
  ];

  private applyFilters(
    qb: any,
    filters: Record<string, any> | undefined,
    search?: string,
  ): void {
    const dateFields = ['created_at', 'updated_at'];
    const keysFilter = Object.keys(filters || {});
    const searchFields =
      keysFilter.length > 0
        ? keysFilter
        : UserroleService.SEARCH_FIELDS_DEFAULT;

    if (search && searchFields.length > 0) {
      const sanitized = String(search).trim();
      qb.where((inner: any) => {
        searchFields.forEach((field) => {
          if (dateFields.includes(field)) {
            inner.orWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
              field,
              `%${escapeLike(sanitized)}%`,
            ]);
          } else {
            inner.orWhere(
              this.columnFor(field),
              'ilike',
              `%${escapeLike(sanitized)}%`,
            );
          }
        });
      });
    }

    Object.entries(filters || {}).forEach(([key, rawValue]) => {
      // Cek eksplisit, bukan `if (value)`: nilai '0' adalah filter sah.
      if (rawValue === null || rawValue === undefined || rawValue === '')
        return;

      const sanitizedValue = String(rawValue);
      if (dateFields.includes(key)) {
        qb.andWhereRaw("TO_CHAR(u.??, 'DD-MM-YYYY HH24:MI:SS') ILIKE ?", [
          key,
          `%${escapeLike(sanitizedValue)}%`,
        ]);
      } else {
        qb.andWhere(
          this.columnFor(key),
          'ilike',
          `%${escapeLike(sanitizedValue)}%`,
        );
      }
    });
  }
  async create(createUserroleDto: CreateUserroleDto, trx: any) {
    try {
      const { user_id, role_id, modifiedby } = createUserroleDto as any;

      const insertedData = {
        id: await uuidV7(trx),
        user_id: String(user_id),
        role_id: String(role_id),
        modifiedby: modifiedby ?? 'unknown',
        created_at: trx.fn.now(),
        updated_at: trx.fn.now(),
      };

      const [newItem] = await trx(this.tableName)
        .insert(insertedData)
        .returning('*');

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'ADD USER ROLE',
          idtrans: newItem.id,
          nobuktitrans: newItem.id,
          aksi: 'ADD',
          datajson: JSON.stringify(newItem),
          modifiedby: insertedData.modifiedby,
        },
        trx,
      );

      return newItem;
    } catch (error) {
      this.logger.error('Error creating user role', error?.stack);
      throw new InternalServerErrorException('Failed to create user role');
    }
  }

  async findAll(
    userId: string,
    trx: any,
    { search, filters, pagination, sort }: Partial<FindAllParams> = {},
  ) {
    const { page = 1, limit = 0 } = pagination ?? {};

    const kosong = {
      data: [] as any[],
      total: 0,
      pagination: {
        currentPage: Number(page),
        totalPages: 0,
        totalItems: 0,
        itemsPerPage: Number(limit),
      },
    };

    if (!userId) return kosong;

    try {
      const scoped = (qb: any) => {
        qb.where('u.user_id', String(userId));
        this.applyFilters(qb, filters, search);
      };

      const countResult = await this.baseQuery(trx)
        .modify(scoped)
        .count('u.id as total')
        .first();
      const total = Number(countResult?.total ?? 0);

      // `id` SENGAJA diisi role_id, bukan id baris pivot: FormUserRole
      // memetakan item.id -> roleIds dan mengirimkannya kembali saat simpan.
      // id baris pivot tetap tersedia lewat userrole_id.
      const query = this.baseQuery(trx)
        .modify(scoped)
        .select(
          'u.role_id as id',
          'u.id as userrole_id',
          'u.user_id',
          'u.user_username as username',
          'u.user_nama',
          'u.rolename',
          'u.statusaktif',
          'u.statusaktif_text',
          'u.statusaktif_memo',
          'u.modifiedby',
          trx.raw(
            "TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at",
          ),
          trx.raw(
            "TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at",
          ),
        );

      const sortBy = sort?.sortBy || 'rolename';
      const sortDirection =
        String(sort?.sortDirection).toLowerCase() === 'desc' ? 'desc' : 'asc';
      query.orderBy(this.columnFor(sortBy), sortDirection);
      // Tiebreaker WAJIB: tanpa ini urutan dua baris bernilai sama tidak
      // dijamin stabil antar query, dan baris bisa muncul/hilang antar halaman.
      query.orderBy('u.id', 'asc');

      if (Number(limit) > 0) {
        query.offset((Number(page) - 1) * Number(limit)).limit(Number(limit));
      }

      const data = await query;
      const totalPages =
        Number(limit) > 0 ? Math.ceil(total / Number(limit)) : 1;

      return {
        data,
        total,
        pagination: {
          currentPage: Number(page),
          totalPages,
          totalItems: total,
          itemsPerPage: Number(limit),
        },
      };
    } catch (error) {
      this.logger.error('Error fetching user role', error?.stack);
      throw new InternalServerErrorException('Failed to fetch user role');
    }
  }

  /**
   * Query baris laporan/export. SELALU dipagari `user_id`: userrole itu tabel
   * pivot, barisnya hanya berarti dalam konteks satu user — tanpa pagar ini
   * cetak/export dari layar satu user akan memuat role milik semua user.
   */
  buildExportQuery(
    {
      userId,
      search,
      filters,
      sort,
    }: Pick<FindAllParams, 'search' | 'filters' | 'sort'> & { userId: string },
    db: any,
  ) {
    const safeFilters = filters || {};
    const sortBy = sort?.sortBy || 'rolename';
    const sortDirection =
      sort?.sortDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';

    const query = db(`${this.viewName} as u`)
      .select([
        'u.id as id',
        'u.user_id',
        'u.user_username as username',
        'u.user_nama',
        'u.rolename',
        'u.statusaktif',
        'u.statusaktif_text',
        'u.modifiedby',
        db.raw("TO_CHAR(u.created_at, 'DD-MM-YYYY HH24:MI:SS') as created_at"),
        db.raw("TO_CHAR(u.updated_at, 'DD-MM-YYYY HH24:MI:SS') as updated_at"),
      ])
      .where('u.user_id', String(userId))
      .modify((qb: any) => this.applyFilters(qb, safeFilters, search));

    query.orderBy(this.columnFor(sortBy), sortDirection);
    // Tiebreaker WAJIB, sama dengan findAll: dua baris bernilai sama harus
    // selalu keluar dengan urutan yang sama.
    query.orderBy('u.id', 'asc');

    return query;
  }

  async countExportRows(
    {
      userId,
      search,
      filters,
    }: Pick<FindAllParams, 'search' | 'filters'> & { userId: string },
    db: any,
  ): Promise<number> {
    const result = await db(`${this.viewName} as u`)
      .count('u.id as total')
      .where('u.user_id', String(userId))
      .modify((qb: any) => this.applyFilters(qb, filters || {}, search))
      .first();

    return Number(result?.total ?? 0);
  }

  /**
   * Data LaporanUserRole.mrt: baris yang lolos filter & sort grid, ditambah
   * kolom cetak yang dibaca bagian header template.
   */
  async loadReportData(
    params: Pick<FindAllParams, 'search' | 'filters' | 'sort'> & {
      userId: string;
    },
    { username, judullaporan }: { username: string; judullaporan?: string },
    db: any,
  ) {
    const rows = await this.buildExportQuery(params, db);

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const tglcetak =
      `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    // Nama user pemilik role diambil dari barisnya sendiri supaya judul tetap
    // benar walau pemanggil tidak mengirim judullaporan.
    const pemilik = rows[0]?.user_nama || rows[0]?.username || '';

    return rows.map((row: any) => ({
      ...row,
      judullaporan:
        judullaporan ??
        (pemilik ? `Laporan User Role - ${pemilik}` : 'Laporan User Role'),
      usercetak: username,
      tglcetak,
      judul: 'PT.TRANSPORINDO AGUNG SEJAHTERA',
    }));
  }

  /** Definisi sheet export — dipakai jalur background (streaming). */
  readonly exportSheet = {
    sheetName: 'Data Export',
    titleLines: [
      'PT. TRANSPORINDO AGUNG SEJAHTERA',
      'LAPORAN USER ROLE',
      'Data Export',
    ],
    headers: [
      'NO.',
      'USERNAME',
      'NAMA USER',
      'ROLE',
      'STATUS AKTIF',
      'MODIFIED BY',
      'CREATED AT',
      'UPDATED AT',
    ],
    // Mode streaming tidak bisa auto-fit, jadi lebarnya ditetapkan di sini.
    columnWidths: [5, 20, 30, 30, 15, 20, 22, 22],
    mapRow: (row: any, rowNumber: number) => [
      rowNumber,
      row.username,
      row.user_nama,
      row.rolename,
      row.statusaktif_text,
      row.modifiedby,
      row.created_at,
      row.updated_at,
    ],
  };

  async update(
    id: string,
    updateUserroleDto: UpdateUserroleDto,
    modifiedBy: string,
    trx: any,
  ) {
    try {
      const { roleIds } = updateUserroleDto;

      // Jika roleIds null, kita asumsikan tidak ada role yang diberikan.
      // Contoh: hapus semua role user atau set roleIds ke array kosong.
      if (!roleIds) {
        await trx('userrole').where('user_id', id).delete();
        return { status: true, message: 'User roles updated successfully' };
      }
      // Loop untuk setiap roleId yang diterima
      for (const roleId of roleIds) {
        const existingRole = await trx('userrole')
          .where('user_id', id)
          .andWhere('role_id', roleId)
          .first();

        if (existingRole) {
          await trx('userrole')
            .where('user_id', id)
            .andWhere('role_id', roleId)
            .update({
              modifiedby: modifiedBy,
              updated_at: dbMssql.fn.now(),
            });
        } else {
          await trx('userrole').insert({
            id: await uuidV7(trx),
            user_id: id,
            role_id: roleId,
            modifiedby: modifiedBy,
            created_at: dbMssql.fn.now(),
            updated_at: dbMssql.fn.now(),
          });
        }
      }

      // Hapus role yang tidak termasuk dalam roleIds
      await trx('userrole')
        .where('user_id', id)
        .whereNotIn('role_id', roleIds)
        .delete();
      const { abilities } = await this.utilsService.fetchUserRolesAndAbilities(
        id,
        trx,
      );

      // Update menu after roles and ACL updates
      const menuData = await this.utilsService.getDataMenuSidebar(trx);
      const menuString = this.utilsService.buildMenuString(menuData, abilities);
      await trx('users').update({ menu: menuString }).where('id', id);
      return { status: true, message: 'User roles updated successfully' };
    } catch (error) {
      console.error('Error updating user roles in service:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      // Pesan apa adanya, bukan 'Failed to ...': yang diawali failed/unable/
      // error disamarkan SafeExceptionFilter jadi 'TERJADI KESALAHAN PADA
      // SISTEM' sehingga penyebabnya hilang dari layar.
      throw new InternalServerErrorException(
        'ROLE USER GAGAL DISIMPAN. SILAKAN COBA LAGI.',
      );
    }
  }

  async remove(id: string, trx: any, modifiedby = 'unknown') {
    try {
      const existing = await trx(this.tableName)
        .where('id', String(id))
        .first();
      if (!existing) {
        throw new NotFoundException(`User role ${id} tidak ditemukan`);
      }

      await trx(this.tableName).where('id', String(id)).delete();

      await this.logTrailService.create(
        {
          namatabel: this.tableName,
          postingdari: 'DELETE USER ROLE',
          idtrans: String(id),
          nobuktitrans: String(id),
          aksi: 'DELETE',
          datajson: JSON.stringify(existing),
          modifiedby,
        },
        trx,
      );

      return { status: true, message: 'User role deleted successfully' };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.logger.error('Error deleting user role', error?.stack);
      throw new InternalServerErrorException('Failed to delete user role');
    }
  }
}
