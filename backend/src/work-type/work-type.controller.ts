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
import { CreateWorkTypeDto, UpdateWorkTypeDto } from './work-type.dto';
import { WorkTypeService } from './work-type.service';

@Controller('work-types')
export class WorkTypeController {
  constructor(private readonly service: WorkTypeService) {}

  @Get()
  list(@Query() query: PageQueryDto) {
    return this.service.list(query);
  }

  @Post()
  create(@Body() dto: CreateWorkTypeDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  update(@Param('id', UuidParam) id: string, @Body() dto: UpdateWorkTypeDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', UuidParam) id: string) {
    return this.service.remove(id);
  }
}
