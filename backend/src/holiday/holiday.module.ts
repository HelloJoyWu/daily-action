import { Module } from '@nestjs/common';
import { HolidayCalendarController } from './holiday-calendar.controller';
import { HolidayCalendarService } from './holiday-calendar.service';

@Module({
  controllers: [HolidayCalendarController],
  providers: [HolidayCalendarService],
  exports: [HolidayCalendarService],
})
export class HolidayModule {}
