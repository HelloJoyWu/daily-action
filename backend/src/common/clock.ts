import { Injectable } from '@nestjs/common';

/** 目前時間的唯一來源；測試可替換成固定時間，不受執行當天影響 */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}
