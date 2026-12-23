import { Module } from '@nestjs/common';
import { ClockModule } from '../common/clock.module';
import { DailyRecordController } from './daily-record.controller';
import { DailyRecordService } from './daily-record.service';

@Module({
  imports: [ClockModule],
  controllers: [DailyRecordController],
  providers: [DailyRecordService],
})
export class DailyRecordModule {}
