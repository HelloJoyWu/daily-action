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
import { PageQueryDto } from '../common/pagination';
import { UuidParam } from '../common/validation';
import {
  CreateWorkDto,
  UpdateWorkDto,
  UpdateWorkStatusDto,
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

  /** 必須在 :id 之前，否則會被當成工作 ID */
  @Get('unscheduled')
  listUnscheduled(@Query() query: PageQueryDto) {
    return this.service.listUnscheduled(query);
  }

  @Get(':id')
  get(@Param('id', UuidParam) id: string) {
    return this.service.get(id);
  }

  @Patch(':id')
  update(@Param('id', UuidParam) id: string, @Body() dto: UpdateWorkDto) {
    return this.service.update(id, dto);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateWorkStatusDto,
  ) {
    return this.service.updateStatus(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', UuidParam) id: string, @Body() dto: VersionDto) {
    return this.service.remove(id, dto.version);
  }
}
