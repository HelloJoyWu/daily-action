import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { UuidParam } from '../common/validation';
import {
  CreateWorkDto,
  UpdateWorkDto,
  VersionDto,
  WorkListQueryDto,
} from './work.dto';
import { WorkService } from './work.service';

@Controller('works')
export class WorkController {
  constructor(private readonly service: WorkService) {}

  @Get()
  list(@Query() query: WorkListQueryDto) {
    return this.service.list(query);
  }

  @Post()
  create(@Body() dto: CreateWorkDto) {
    return this.service.create(dto);
  }

  @Get(':id')
  get(@Param('id', UuidParam) id: string) {
    return this.service.get(id);
  }

  @Patch(':id')
  update(@Param('id', UuidParam) id: string, @Body() dto: UpdateWorkDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', UuidParam) id: string, @Body() dto: VersionDto) {
    return this.service.remove(id, dto.version);
  }
}
