import path from 'node:path';
import { TYPICAL_MIN_STORES, addDays, median, type PriceHistoryFile } from '@sale-radar/shared';
import { readJson, writeJsonAtomic } from './lib/cache.ts';

/**
 * 상품별 전국 보통 가격(중간값)을 조사일마다 쌓아 "가격 흐름"을 만든다.
 *
 * 원자료는 60일만 보관하지만 중간값은 작아서 반년 치를 따로 보관한다.
 * 어떤 조사에는 일부 체인이 통째로 없어서(값이 싼 체인이 빠지면 중간값이 튄다),
 * 판매점이 가장 많은 조사의 80% 가 안 되는 날은 흐름에서 뺀다.
 */

export const HISTORY_DAYS = 26 * 7;
const COMPLETE_SHARE = 0.8;

interface DayStats {
  /** 조사한 판매점 수 */
  stores: number;
  /** 상품 id → 중간값 */
  prices: Record<string, number>;
}

export interface PriceHistoryCache {
  days: Record<string, DayStats>;
  /** 물어봤지만 조사 자료가 없던 금요일 */
  empty: string[];
}

export interface PriceRow {
  entpId: string;
  goodId: string;
  price: number;
}

/** 상품별 중간값 (파는 매장이 적은 상품은 뺀다) */
export function typicalPrices(rows: Iterable<Pick<PriceRow, 'goodId' | 'price'>>): Record<string, number> {
  const byGood = new Map<string, number[]>();
  for (const { goodId, price } of rows) {
    const list = byGood.get(goodId) ?? [];
    list.push(price);
    byGood.set(goodId, list);
  }
  const out: Record<string, number> = {};
  for (const [id, list] of byGood) if (list.length >= TYPICAL_MIN_STORES) out[id] = median(list);
  return out;
}

const cacheFile = (rawDir: string) => path.join(rawDir, 'price-history.json');

export async function readPriceHistory(rawDir: string): Promise<PriceHistoryCache> {
  const saved = await readJson<PriceHistoryCache>(cacheFile(rawDir)).catch(() => undefined);
  return { days: saved?.days ?? {}, empty: saved?.empty ?? [] };
}

export const writePriceHistory = (rawDir: string, cache: PriceHistoryCache) =>
  writeJsonAtomic(cacheFile(rawDir), cache);

/** 한 조사일의 가격을 넣는다. 나중에 판매점이 더 올라왔으면 새로 계산한다 */
export function recordDay(cache: PriceHistoryCache, day: string, rows: PriceRow[]): void {
  const stores = new Set(rows.map((r) => r.entpId)).size;
  if (stores === 0 || (cache.days[day]?.stores ?? 0) >= stores) return;
  cache.days[day] = { stores, prices: typicalPrices(rows) };
}

/**
 * 오래된 날을 지우고, 화면에 쓸 모양으로.
 * 마지막 날은 언제나 화면에 보이는 지금의 보통 가격(now)이다. 최신 조사에 일부 체인이 빠졌으면
 * now 는 그 체인의 지난 조사 가격을 채워 계산한 값이라 흐름에 넣어도 튀지 않는다.
 */
export function buildHistoryFile(
  cache: PriceHistoryCache,
  latestDay: string,
  now: Record<string, number>,
): PriceHistoryFile {
  const oldest = addDays(latestDay, -HISTORY_DAYS);
  for (const day of Object.keys(cache.days)) if (day < oldest) delete cache.days[day];
  cache.empty = cache.empty.filter((d) => d >= oldest);
  const most = Math.max(0, ...Object.values(cache.days).map((d) => d.stores));
  const days = Object.keys(cache.days)
    .filter((d) => d !== latestDay && cache.days[d].stores >= most * COMPLETE_SHARE)
    .sort();
  const columns = [...days.map((d) => cache.days[d].prices), now];
  const ids = new Set(columns.flatMap((c) => Object.keys(c)));
  return {
    days: [...days, latestDay],
    prices: Object.fromEntries([...ids].sort().map((id) => [id, columns.map((c) => c[id] ?? null)])),
  };
}

/** 아직 채우지 않은 지난 금요일 (최근 것부터) */
export function missingDays(cache: PriceHistoryCache, latestDay: string): string[] {
  const out: string[] = [];
  for (let d = addDays(latestDay, -7); d >= addDays(latestDay, -HISTORY_DAYS); d = addDays(d, -7)) {
    if (!cache.days[d] && !cache.empty.includes(d)) out.push(d);
  }
  return out;
}
