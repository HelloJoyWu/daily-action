import { Module } from '@nestjs/common';
import { ClockModule } from '../common/clock.module';
import { WorkController } from './work.controller';
import { WorkService } from './work.service';

@Module({
  imports: [ClockModule],
  controllers: [WorkController],
  providers: [WorkService],
})
export class WorkModule {}
