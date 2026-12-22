import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { UuidParam } from '../common/validation';
import {
  SaveScheduleDto,
  SchedulePreviewDto,
  ScheduleQueryDto,
} from './schedule.dto';
import { ScheduleService } from './schedule.service';

@Controller('works/:id/schedule')
export class ScheduleController {
  constructor(private readonly service: ScheduleService) {}

  @Get()
  list(@Param('id', UuidParam) id: string, @Query() query: ScheduleQueryDto) {
    return this.service.list(id, query);
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Param('id', UuidParam) id: string, @Body() dto: SchedulePreviewDto) {
    return this.service.preview(id, dto);
  }

  @Put()
  save(@Param('id', UuidParam) id: string, @Body() dto: SaveScheduleDto) {
    return this.service.save(id, dto);
  }
}
