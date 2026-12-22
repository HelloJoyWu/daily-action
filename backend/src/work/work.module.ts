import { Module } from '@nestjs/common';
import { Clock } from '../common/clock';
import { WorkController } from './work.controller';
import { WorkService } from './work.service';

@Module({
  controllers: [WorkController],
  providers: [WorkService, Clock],
})
export class WorkModule {}
