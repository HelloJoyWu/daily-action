import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Post,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsInt,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { QueryFailedError } from 'typeorm';
import { API_PREFIX, configureApp, serveFrontend } from './app-setup';
import { HolidayDataIncompleteError } from './common/app-error';

class ItemDto {
  @IsString()
  date!: string;
}

class SampleDto {
  @IsInt()
  days!: number;

  @IsOptional()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => ItemDto)
  items?: ItemDto[];
}

function dbError(errno: number) {
  return new QueryFailedError(
    'SELECT secret_column',
    [],
    Object.assign(new Error('secret db message'), { errno }),
  );
}

@Controller('sample')
class SampleController {
  @Post()
  @HttpCode(200)
  create(@Body() dto: SampleDto) {
    return { count: dto.items?.length ?? 0 };
  }

  @Get('app-error')
  appError() {
    throw new HolidayDataIncompleteError([2028]);
  }

  @Get('plain-404')
  plain404() {
    throw new NotFoundException();
  }

  @Get('deadlock')
  deadlock() {
    throw dbError(1213);
  }

  @Get('lock-timeout')
  lockTimeout() {
    throw dbError(1205);
  }

  @Get('db-error')
  dbError() {
    throw dbError(1064);
  }

  @Get('unknown')
  unknown() {
    throw new Error('secret internal message');
  }
}

describe('HTTP 共用設定', () => {
  let app: NestExpressApplication;
  const url = `/${API_PREFIX}/sample`;
  const post = (body: string | object) =>
    request(app.getHttpServer())
      .post(url)
      .set('Content-Type', 'application/json')
      .send(body);
  const get = (path: string) =>
    request(app.getHttpServer()).get(`${url}/${path}`);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const module = await Test.createTestingModule({
      controllers: [SampleController],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it('合法輸入通過', async () => {
    await post({ days: 1, items: [{ date: 'x' }] }).expect(200, { count: 1 });
  });

  it('欄位錯誤放在 details.fields，巢狀欄位含路徑', async () => {
    const res = await post({ days: 1.5, items: [{ date: 1 }], extra: 1 });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: '輸入資料格式不正確',
      details: {
        fields: {
          days: [expect.any(String)],
          extra: [expect.any(String)],
          'items.0.date': [expect.any(String)],
        },
      },
    });
  });

  it.each([
    ['字串數字', { days: '5' }],
    ['缺值', {}],
    ['null', { days: null }],
  ])('%s 不被接受為整數', async (_, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty('details.fields.days');
  });

  it('JSON 語法錯誤回 400，不回傳解析細節', async () => {
    await post('{"days":').expect(400, {
      code: 'VALIDATION_ERROR',
      message: '請求格式不正確',
    });
  });

  it('可接受 65535 筆項目', async () => {
    await post({
      days: 1,
      items: Array(65535).fill({ date: '2026-12-25' }),
    }).expect(200, { count: 65535 });
  });

  it('5 MB 不因大小被拒，超過 8 MB 回 413', async () => {
    const padded = (bytes: number) =>
      JSON.stringify({ days: 1, pad: 'x'.repeat(bytes) });
    const accepted = await post(padded(5 * 1024 * 1024));
    expect(accepted.status).toBe(400); // 只因未知欄位 pad 被拒
    expect(accepted.body).toHaveProperty('details.fields.pad');

    await post(padded(8 * 1024 * 1024)).expect(413, {
      code: 'PAYLOAD_TOO_LARGE',
      message: '請求內容超過大小上限',
    });
  });

  it('AppError 保留 code、狀態與 details', async () => {
    const res = await get('app-error');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'HOLIDAY_DATA_INCOMPLETE',
      details: { missingYears: [2028] },
    });
  });

  it.each(['plain-404', 'no-such-route'])('%s 回統一格式 404', async (p) => {
    await get(p).expect(404, {
      code: 'NOT_FOUND',
      message: '找不到請求的資源',
    });
  });

  it.each(['deadlock', 'lock-timeout'])('%s 回可重試的 503', async (p) => {
    const res = await get(p);
    expect(res.status).toBe(503);
    expect(res.body).toHaveProperty('code', 'TRANSACTION_RETRY_REQUIRED');
    expect(res.text).not.toContain('secret');
  });

  it.each(['db-error', 'unknown'])('%s 回 500 且不洩漏細節', async (p) => {
    await get(p).expect(500, {
      code: 'INTERNAL_ERROR',
      message: '系統發生未預期的錯誤',
    });
  });
});

describe('正式版提供前端畫面', () => {
  let app: NestExpressApplication;
  let dir: string;
  const get = (path: string) => request(app.getHttpServer()).get(path);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'worklog-'));
    writeFileSync(join(dir, 'index.html'), '<title>首頁</title>');
    writeFileSync(join(dir, 'main-5YBIAKER.js'), 'js');
    const module = await Test.createTestingModule({
      controllers: [SampleController],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    configureApp(app);
    serveFrontend(app, dir);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true });
  });

  it.each(['/', '/daily', '/works/abc?date=2026-12-23', '/apix'])(
    '%s 回傳首頁，且每次都確認新版本',
    async (path) => {
      const res = await get(path).expect(200);
      expect(res.text).toContain('首頁');
      expect(res.headers['cache-control']).toBe('no-cache');
    },
  );

  it('檔名含雜湊的檔案長期快取', async () => {
    const res = await get('/main-5YBIAKER.js').expect(200);
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it.each(['/api', `/${API_PREFIX}/no-such`, '/no-such.js', '/..%2fsecret.js'])(
    '%s 不會誤回首頁',
    async (path) => {
      const res = await get(path).expect(404);
      expect(res.body).toHaveProperty('code', 'NOT_FOUND');
    },
  );

  it('API 照常運作；非 GET 的未知網址回 404', async () => {
    await request(app.getHttpServer())
      .post(`/${API_PREFIX}/sample`)
      .send({ days: 1 })
      .expect(200, { count: 0 });
    await request(app.getHttpServer()).post('/daily').expect(404);
  });
});
