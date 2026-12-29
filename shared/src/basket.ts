import { KCA_FLAG_DISCOUNT, KCA_FLAG_ONE_PLUS_ONE, type KcaNearbyStore, type KcaProductsFile } from './kca.ts';
import type { BasketItem, BasketStore } from './types.ts';

/**
 * 장바구니 최저가: 담은 상품(참가격 상품 id)을 주변 조사 매장마다 합계를 내서
 * "한 곳에서 다 사면 어디가 제일 싼지"와 "따로따로 가장 싼 곳에서 사면 얼마인지"를 계산한다.
 */
export function kcaBasket(
  nearby: KcaNearbyStore[],
  products: KcaProductsFile,
  productIds: string[],
): { items: BasketItem[]; stores: BasketStore[] } {
  const ids = [...new Set(productIds)].filter((id) => products[id]);
  const wanted = new Set(ids);
  const items = new Map<string, BasketItem>(
    ids.map((id) => [id, { productId: id, name: products[id][0], unit: products[id][1] || undefined, storeCount: 0 }]),
  );
  const stores: BasketStore[] = [];
  for (const { store, raw } of nearby) {
    const prices: Record<string, number> = {};
    const deals: string[] = [];
    let total = 0;
    for (const [goodId, price, flags] of raw.prices) {
      if (!wanted.has(goodId) || prices[goodId] !== undefined) continue;
      prices[goodId] = price;
      total += price;
      if (flags & (KCA_FLAG_DISCOUNT | KCA_FLAG_ONE_PLUS_ONE)) deals.push(goodId);
      const item = items.get(goodId)!;
      item.storeCount += 1;
      if (item.min === undefined || price < item.min) {
        item.min = price;
        item.minStoreId = store.id;
      }
    }
    const found = Object.keys(prices).length;
    if (found > 0)
      stores.push({ store, prices, deals, ...(raw.inspectDay ? { inspectDay: raw.inspectDay } : {}), found, total });
  }
  stores.sort((a, b) => b.found - a.found || a.total - b.total || a.store.distance - b.store.distance);
  return { items: ids.map((id) => items.get(id)!), stores: stores.slice(0, 30) };
}
