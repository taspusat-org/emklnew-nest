import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Put,
  UseGuards,
  Req,
  InternalServerErrorException,
} from '@nestjs/common';
import { UserroleService } from './userrole.service';
import { CreateUserroleDto } from './dto/create-userrole.dto';
import {
  UpdateUserroleDto,
  UpdateUserroleSchema,
} from './dto/update-userrole.dto';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation.pipe';
import { dbMssql } from 'src/common/utils/db';
import { AuthGuard } from '../auth/auth.guard';
import { FindAllDto, FindAllParams } from 'src/common/interfaces/all.interface';

@Controller('userrole')
export class UserroleController {
  constructor(private readonly userroleService: UserroleService) {}

  @UseGuards(AuthGuard)
  @Post()
  async create(@Body() createUserroleDto: CreateUserroleDto, @Req() req: any) {
    const modifiedby = req.user?.user?.username || 'unknown';
    const trx = await dbMssql.transaction();
    try {
      const result = await this.userroleService.create(
        { ...createUserroleDto, modifiedby } as any,
        trx,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  @Get(':id')
  async findAll(@Param('id') id: string, @Query() query: FindAllDto) {
    const { search, page, limit, sortBy, sortDirection, ...filters } = query;

    const params: Partial<FindAllParams> = {
      search,
      filters,
      pagination: {
        page: page || 1,
        limit: limit === 0 || !limit ? undefined : limit,
      },
      sort: {
        sortBy: sortBy || 'rolename',
        sortDirection: (sortDirection || 'asc') as 'asc' | 'desc',
      },
    };

    const trx = await dbMssql.transaction();
    try {
      const result = await this.userroleService.findAll(
        String(id),
        trx,
        params,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }

  @UseGuards(AuthGuard)
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateUserroleSchema))
    data: UpdateUserroleDto,
    @Req() req: any,
  ) {
    const modifiedBy = req.user?.user?.username || 'unknown';

    const trx = await dbMssql.transaction();

    try {
      // JANGAN Number(): id user berupa UUID teks, Number() menghasilkan
      // NaN sehingga where('user_id', ...) tidak pernah cocok.
      const result = await this.userroleService.update(
        String(id),
        data,
        modifiedBy,
        trx,
      );

      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      console.error('Error updating user roles:', error);
      throw new InternalServerErrorException('Failed to update user roles');
    }
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    const modifiedby = req.user?.user?.username || 'unknown';
    const trx = await dbMssql.transaction();
    try {
      const result = await this.userroleService.remove(
        String(id),
        trx,
        modifiedby,
      );
      await trx.commit();
      return result;
    } catch (error) {
      await trx.rollback();
      throw error;
    }
  }
}
