import 'reflect-metadata';
import { config } from 'dotenv';
import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from './config/database.config';

// 給 TypeORM CLI 使用（npm run migration:run 等指令）。
config({ quiet: true });

export default new DataSource(buildDataSourceOptions());
