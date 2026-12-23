import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import { MonthQueryDto } from './calendar.dto';
import { CalendarService } from './calendar.service';

@Controller('calendar')
export class CalendarController {
  constructor(private readonly service: CalendarService) {}

  @Get()
  getMonth(@Query() { month }: MonthQueryDto) {
    return this.service.getMonth(month);
  }

  @Get('export')
  async export(@Query() { month }: MonthQueryDto) {
    return new StreamableFile(
      Buffer.from(await this.service.exportMonth(month)),
      {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="work-records-${month}.csv"`,
      },
    );
  }
}
