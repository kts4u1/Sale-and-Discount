import { distanceMeters } from './deal-utils.ts';
import { KCA_TILE_DEG, type KcaManifest } from './kca.ts';
import { tilesForCircle } from './osm.ts';
import type { CategoryId, Deal, LatLng, PriceItem, Store } from './types.ts';

/**
 * 착한가격업소 - 행정안전부 기준으로 지자체가 지정한 "물가안정 모범업소".
 * 전국 자료는 업데이트 작업이 2주에 한 번 받아 격자 파일(data/kca/g/)로 만들고,
 * 따로 가진 CSV 는 `npm run import -- goodprice 파일.csv` 로 server/data/goodprice.json 에 더할 수 있다.
 */
export interface GoodPriceStore {
  id: string;
  name: string;
  category: CategoryId;
  categoryDetail?: string;
  lat: number;
  lng: number;
  address?: string;
  phone?: string;
  items: PriceItem[];
  region?: string;
  baseDate?: string;
}

export interface GoodPriceFile {
  updatedAt?: string;
  /** 메뉴·가격 기준일 (업소에 따로 없을 때) */
  baseDate?: string;
  stores: GoodPriceStore[];
}

/** 전국 착한가격업소 격자 파일 */
export interface GoodPriceTileFile {
  tile: string;
  stores: GoodPriceStore[];
}

export const goodPriceTileFile = (key: string) => `g/${key}.json`;

/** 반경을 덮는 착한가격업소 격자 중 자료가 있는 것 */
export function goodPriceTilesForCircle(
  manifest: Pick<KcaManifest, 'goodTiles'>,
  center: LatLng,
  radius: number,
): string[] {
  const tiles = manifest.goodTiles ?? {};
  return tilesForCircle(center, radius, KCA_TILE_DEG)
    .map((t) => `${t.lat}_${t.lng}`)
    .filter((key) => tiles[key] !== undefined);
}

/** 여러 자료(전국 격자 + 직접 넣은 CSV)를 하나로 */
export function mergeGoodPrice(
  manifest: Pick<KcaManifest, 'goodPrice'> | null,
  tiles: GoodPriceTileFile[],
  extra: GoodPriceFile,
): GoodPriceFile {
  const info = manifest?.goodPrice;
  return {
    updatedAt: info?.updatedAt ?? extra.updatedAt,
    baseDate: info?.baseDate ?? extra.baseDate,
    stores: [...tiles.flatMap((t) => t.stores), ...extra.stores],
  };
}

/** 행정 용어 → 쉬운 말 */
const EASY_NAME: Record<string, string> = {
  기타요식업: '분식·간식',
  기타비요식업: '생활 서비스',
  이용업: '이발소',
  미용업: '미용실',
  세탁업: '세탁소',
  목욕업: '목욕탕',
  숙박업: '숙박',
};

/** 반경 안의 착한가격업소를 매장·행사로 */
export function goodPriceDeals(
  data: GoodPriceFile,
  center: LatLng,
  radius: number,
): { deals: Deal[]; stores: Store[] } {
  const deals: Deal[] = [];
  const stores: Store[] = [];
  for (const s of data.stores) {
    if (distanceMeters(center, s) > radius) continue;
    const store: Store = {
      id: `goodprice:${s.id}`,
      name: s.name,
      category: s.category,
      categoryDetail: s.categoryDetail
        ? `착한가격업소 > ${EASY_NAME[s.categoryDetail] ?? s.categoryDetail}`
        : '착한가격업소',
      lat: s.lat,
      lng: s.lng,
      address: s.address,
      phone: s.phone,
      sources: ['goodprice'],
    };
    stores.push(store);
    const baseDate = s.baseDate ?? data.baseDate;
    const at = baseDate ? `${baseDate}T00:00:00+09:00` : (data.updatedAt ?? new Date().toISOString());
    const menuText = s.items
      .slice(0, 3)
      .map((i) => `${i.name} ${i.price.toLocaleString('ko-KR')}원`)
      .join(', ');
    deals.push({
      id: `goodprice:${s.id}`,
      storeId: store.id,
      title: s.items[0] ? `${s.items[0].name} ${s.items[0].price.toLocaleString('ko-KR')}원` : `${s.name} 착한가격`,
      productName: s.items[0]?.name,
      description: `지자체가 지정한 착한가격업소입니다.${menuText ? ` 대표 메뉴: ${menuText}` : ''}${
        baseDate ? ` (${baseDate} 기준. 가격이 바뀌었을 수 있어요)` : ''
      }`,
      type: 'good_price',
      category: s.category,
      // 제목과 같은 대표 메뉴 가격 (가장 싼 것은 공깃밥·추가 메뉴일 때가 많다)
      salePrice: s.items[0]?.price,
      items: s.items,
      tags: ['착한가격업소', s.region].filter((v): v is string => Boolean(v)),
      source: 'goodprice',
      sourceUrl: 'https://www.goodprice.go.kr',
      createdAt: at,
      updatedAt: at,
      likes: 0,
      confirms: 0,
      expiredReports: 0,
    });
  }
  return { deals, stores };
}
