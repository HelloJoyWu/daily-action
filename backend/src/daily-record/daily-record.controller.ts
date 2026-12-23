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
import { VersionDto } from '../work/work.dto';
import {
  CreateDailyRecordDto,
  DayQueryDto,
  UpdateDailyRecordDto,
} from './daily-record.dto';
import { DailyRecordService } from './daily-record.service';

@Controller()
export class DailyRecordController {
  constructor(private readonly service: DailyRecordService) {}

  @Get('daily-records')
  getDay(@Query() { date }: DayQueryDto) {
    return this.service.getDay(date);
  }

  @Get('works/:id/daily-records')
  listByWork(@Param('id', UuidParam) id: string, @Query() query: PageQueryDto) {
    return this.service.listByWork(id, query);
  }

  @Post('daily-records')
  create(@Body() dto: CreateDailyRecordDto) {
    return this.service.create(dto);
  }

  @Patch('daily-records/:id')
  update(
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateDailyRecordDto,
  ) {
    return this.service.update(id, dto);
  }

  @Delete('daily-records/:id')
  @HttpCode(204)
  remove(@Param('id', UuidParam) id: string, @Body() dto: VersionDto) {
    return this.service.remove(id, dto.version);
  }
}
