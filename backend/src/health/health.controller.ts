import { Controller, Get } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { taiwanToday } from '../common/taiwan-date';

@Controller('health')
export class HealthController {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** GET /api/v1.1/health */
  @Get()
  async health() {
    let database = 'down';
    let pendingMigrations: boolean | null = null;
    try {
      await this.dataSource.query('SELECT 1');
      database = 'up';
      pendingMigrations = await this.dataSource.showMigrations();
    } catch {
      database = 'down';
    }
    return {
      status: database === 'up' && !pendingMigrations ? 'ok' : 'degraded',
      database,
      pendingMigrations,
      taiwanToday: taiwanToday(),
      apiVersion: 'v1.1',
    };
  }
}
