import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_PREFIX, configureApp, serveFrontend } from './app-setup';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  if (process.env.STATIC_DIR) serveFrontend(app, process.env.STATIC_DIR);
  // V1.1 為單人使用且無登入（REQ-008 尚未實作），預設只綁定本機，不對外網開放。
  // 容器內設為 0.0.0.0，但不開放連接埠，只能經由 Tailscale 進入（deploy/README.md）。
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, host);
  console.log(`API ready: http://${host}:${port}/${API_PREFIX}`);
}
void bootstrap();
