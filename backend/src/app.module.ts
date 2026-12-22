import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { buildDataSourceOptions } from './config/database.config';
import { HealthController } from './health/health.controller';
import { HolidayModule } from './holiday/holiday.module';
import { ScheduleModule } from './schedule/schedule.module';
import { WorkTypeModule } from './work-type/work-type.module';
import { WorkModule } from './work/work.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      useFactory: () => buildDataSourceOptions(process.env),
    }),
    HolidayModule,
    WorkTypeModule,
    WorkModule,
    ScheduleModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
