/**
 * 匯入官方辦公日曆 CSV。
 *
 *   npm run holiday:import -- --file ../data/holidays/2026.csv \
 *     --source-url "https://data.gov.tw/dataset/14718" --fetched-at 2026-10-23
 *
 * 可一次給多個 --file。
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { AppModule } from '../app.module';
import { HolidayCalendarService } from '../holiday/holiday-calendar.service';

function parseArgs(argv: string[]) {
  const files: string[] = [];
  let sourceUrl: string | null = null;
  let fetchedAt: Date | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file') files.push(argv[++i]);
    else if (a === '--source-url') sourceUrl = argv[++i];
    else if (a === '--fetched-at') {
      fetchedAt = new Date(argv[++i]);
      if (Number.isNaN(fetchedAt.getTime())) {
        throw new Error('--fetched-at 格式錯誤，例如 2026-10-23');
      }
    } else throw new Error(`未知參數：${a}`);
  }
  if (!files.length) throw new Error('請用 --file 指定至少一個 CSV 檔');
  return { files, sourceUrl, fetchedAt };
}

async function main() {
  const { files, sourceUrl, fetchedAt } = parseArgs(process.argv.slice(2));
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  let failed = false;
  try {
    const service = app.get(HolidayCalendarService);
    for (const f of files) {
      const path = resolve(f);
      try {
        const r = await service.importCsv({
          content: readFileSync(path),
          fileName: basename(path),
          sourceUrl,
          fetchedAt,
        });
        const status = !r.created
          ? '已存在相同檔案，未建立新版本'
          : r.isActive
            ? '完整，已啟用'
            : `不完整（缺 ${r.missingDateCount} 天），已保存但不啟用`;
        console.log(
          `[${r.year}] ${basename(path)}：${status}；${r.dayCount} 天；sha256=${r.checksumSha256.slice(0, 12)}…`,
        );
      } catch (e) {
        failed = true;
        console.error(`[失敗] ${basename(path)}：${(e as Error).message}`);
      }
    }
  } finally {
    await app.close();
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
