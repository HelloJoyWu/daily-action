import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { HolidayCalendarService } from './holiday-calendar.service';

@Controller('holiday-calendar')
export class HolidayCalendarController {
  constructor(private readonly service: HolidayCalendarService) {}

  /** GET /api/v1.1/holiday-calendar/coverage?years=2026,2027 */
  @Get('coverage')
  coverage(@Query('years') years?: string) {
    const list = (years ?? String(new Date().getFullYear()))
      .split(',')
      .map((y) => Number(y.trim()));
    if (list.some((y) => !Number.isInteger(y) || y < 1900 || y > 2999)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'years 必須是以逗號分隔的西元年',
      });
    }
    return this.service.getCoverage(list);
  }

  /** GET /api/v1.1/holiday-calendar/versions：所有匯入紀錄（含來源、checksum、是否啟用） */
  @Get('versions')
  versions() {
    return this.service.listVersions();
  }
}
