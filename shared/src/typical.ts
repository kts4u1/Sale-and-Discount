import type { Deal, DealTypeId } from './types.ts';

/** 전국 조사 매장의 "보통 가격"(중간값)을 매기는 데 필요한 최소 매장 수 */
export const TYPICAL_MIN_STORES = 5;
/** 이만큼(%) 넘게 차이 날 때만 싸다·비싸다고 말한다 */
export const TYPICAL_NOTICE_PCT = 5;

/** 중간값 (짝수 개면 가운데 둘의 평균, 원 단위 반올림) */
export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

/** 1+1·2+1 은 한 개당 내는 돈 */
export function pricePerItem(price: number, type: DealTypeId): number {
  if (type === 'one_plus_one') return Math.round(price / 2);
  if (type === 'two_plus_one') return Math.round((price * 2) / 3);
  return price;
}

/** 전국 보통 가격보다 몇 % 싼지 (비싸면 음수). 비교할 수 없으면 undefined */
export function cheaperThanTypical(deal: Pick<Deal, 'salePrice' | 'typicalPrice' | 'type'>): number | undefined {
  if (!deal.typicalPrice || deal.salePrice === undefined) return undefined;
  return Math.round((1 - pricePerItem(deal.salePrice, deal.type) / deal.typicalPrice) * 100);
}

/**
 * 상품별 전국 보통 가격의 흐름 (history.json).
 * prices[상품id][i] 는 days[i] 조사의 중간값 (조사하지 않았으면 null)
 */
export interface PriceHistoryFile {
  days: string[];
  prices: Record<string, (number | null)[]>;
}

export interface PriceHistoryPoint {
  day: string;
  price: number;
}

export function historyPoints(file: PriceHistoryFile | null, productId: string): PriceHistoryPoint[] {
  const list = file?.prices[productId] ?? [];
  return list.flatMap((price, i) => (price ? [{ day: file!.days[i], price }] : []));
}
