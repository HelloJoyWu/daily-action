import { EntityManager, In } from 'typeorm';
import { DB_NOW } from '../common/db-error';
import {
  PlannedDate,
  PlannedDateCancelReason,
  PlannedDateState,
} from '../entities/planned-date.entity';

const BATCH = 1000;

export function* chunks<T>(items: T[]): Generator<T[]> {
  for (let i = 0; i < items.length; i += BATCH) yield items.slice(i, i + BATCH);
}

/** 有效排程，依日期遞增 */
export function findActivePlannedDates(
  em: EntityManager,
  workId: string,
): Promise<PlannedDate[]> {
  return em.getRepository(PlannedDate).find({
    where: { workId, state: PlannedDateState.ACTIVE },
    order: { date: 'ASC' },
  });
}

/**
 * 取消指定的有效排程，保留為歷史。呼叫端須先鎖定 Work。
 * 以主鍵更新而非條件範圍，避免間隙鎖讓不同工作互相死鎖。
 */
export async function cancelPlannedDates(
  em: EntityManager,
  rows: PlannedDate[],
  cancelReason: PlannedDateCancelReason,
  cancelledAt: Date | (() => string) = DB_NOW,
): Promise<void> {
  for (const batch of chunks(rows)) {
    await em.getRepository(PlannedDate).update(
      { id: In(batch.map((p) => p.id)) },
      {
        state: PlannedDateState.CANCELLED,
        cancelReason,
        cancelledAt,
        updatedAt: DB_NOW,
      },
    );
  }
}
