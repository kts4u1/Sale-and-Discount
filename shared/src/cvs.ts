import type { BrandPromotion } from './brand.ts';
import { matchesBrand } from './category.ts';
import { normalizeText } from './deal-utils.ts';
import type { CatalogNearby, DealTypeId, StoreWithDistance } from './types.ts';

/**
 * 편의점 본사의 "이달의 행사" (1+1, 2+1, 할인 …).
 * 업데이트 작업이 하루 한 번 각 편의점 홈페이지의 행사 상품 목록을 받아 data/kca/cvs.json 에 넣는다.
 * 같은 체인이면 전국 어느 지점에서나 같은 행사라, 주변의 그 체인 지점에 붙여 보여준다.
 */

export type CvsKind = '1+1' | '2+1' | '3+1' | 'sale' | 'pick' | 'gift';

export const CVS_KINDS: Record<CvsKind, { type: DealTypeId; label: string }> = {
  '1+1': { type: 'one_plus_one', label: '1+1' },
  '2+1': { type: 'two_plus_one', label: '2+1' },
  '3+1': { type: 'bundle', label: '3+1' },
  sale: { type: 'discount', label: '할인' },
  pick: { type: 'bundle', label: '골라담기' },
  gift: { type: 'gift', label: '덤 증정' },
};

export const CVS_KIND_ORDER: CvsKind[] = ['1+1', '2+1', '3+1', 'sale', 'pick', 'gift'];

/** [상품명, 행사 종류, 가격, 정상가(없으면 0), 사진 주소(없으면 '')] */
export type CvsItemTuple = [string, CvsKind, number, number, string];

export interface CvsCatalog {
  brand: string;
  /** 행사 달 (YYYY-MM) */
  month: string;
  startDate: string;
  endDate: string;
  /** 받은 시각 (ISO) */
  fetchedAt: string;
  sourceUrl: string;
  /** 사진 주소의 공통 앞부분 (파일을 줄이려고 상품마다 뒷부분만 적는다) */
  imageBase?: string;
  items: CvsItemTuple[];
}

export interface CvsFile {
  updatedAt: string;
  catalogs: CvsCatalog[];
}

/** manifest 에 넣는 요약 (목록 파일을 받지 않고도 "이달의 행사 N개"를 보여주려고) */
export interface CvsSummary {
  brand: string;
  month: string;
  startDate: string;
  endDate: string;
  fetchedAt: string;
  count: number;
  byKind: Partial<Record<CvsKind, number>>;
}

/** "2026-12" → 1일 ~ 말일 */
export function monthRange(month: string): { startDate: string; endDate: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { startDate: `${month}-01`, endDate: `${month}-${String(last).padStart(2, '0')}` };
}

export function cvsSummary(c: CvsCatalog): CvsSummary {
  const byKind: CvsSummary['byKind'] = {};
  for (const [, kind] of c.items) byKind[kind] = (byKind[kind] ?? 0) + 1;
  return {
    brand: c.brand,
    month: c.month,
    startDate: c.startDate,
    endDate: c.endDate,
    fetchedAt: c.fetchedAt,
    count: c.items.length,
    byKind,
  };
}

const TITLE_SUFFIX: Record<CvsKind, string> = {
  '1+1': '1+1',
  '2+1': '2+1',
  '3+1': '3+1',
  sale: '할인',
  pick: '골라담기',
  gift: '덤 증정',
};

/** 상품 사진 전체 주소 */
export function cvsImage(c: Pick<CvsCatalog, 'imageBase'>, item: CvsItemTuple): string | undefined {
  const img = item[4];
  if (!img) return undefined;
  return /^https?:/.test(img) ? img : `${c.imageBase ?? ''}${img}`;
}

/** 사진 주소의 가장 흔한 앞부분(마지막 / 까지)을 imageBase 로 빼낸다 */
export function compactCatalog(c: CvsCatalog): CvsCatalog {
  const counts = new Map<string, number>();
  for (const item of c.items) {
    const img = cvsImage(c, item);
    if (img) {
      const base = img.slice(0, img.lastIndexOf('/') + 1);
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
  }
  const base = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!base || base.length < 12) return c;
  return {
    ...c,
    imageBase: base,
    items: c.items.map((item) => {
      const img = cvsImage(c, item) ?? '';
      return [item[0], item[1], item[2], item[3], img.startsWith(base) ? img.slice(base.length) : img];
    }),
  };
}

/** 목록의 상품 하나 → 브랜드 행사 (주변 같은 체인 지점에 붙는다) */
export function cvsItemPromotion(c: CvsCatalog, item: CvsItemTuple): BrandPromotion {
  const [name, kind, price, original] = item;
  return {
    id: `cvs-${c.brand}-${kind}-${name}`,
    brand: c.brand,
    productName: name,
    title: `${name} ${TITLE_SUFFIX[kind]}`,
    type: CVS_KINDS[kind].type,
    category: 'convenience',
    price: price || undefined,
    originalPrice: original && original > price ? original : undefined,
    startDate: c.startDate,
    endDate: c.endDate,
    description:
      `${c.brand} 본사 홈페이지의 ${Number(c.month.slice(5))}월 행사 상품이에요. ` +
      '전국 지점 공통이지만 지점마다 재고가 없거나 참여하지 않을 수 있어요.',
    sourceUrl: c.sourceUrl,
    tags: ['편의점 행사', TITLE_SUFFIX[kind]],
    source: 'cvs',
    imageUrl: cvsImage(c, item),
    updatedAt: c.fetchedAt,
  };
}

/** 검색어가 상품명에 모두 들어 있는 행사 상품 (검색어가 있을 때만 목록에 섞는다) */
export function cvsSearch(file: CvsFile, q: string, limit = 120): BrandPromotion[] {
  const words = q.split(/\s+/).map(normalizeText).filter(Boolean);
  if (words.length === 0) return [];
  const out: BrandPromotion[] = [];
  for (const c of file.catalogs) {
    for (const item of c.items) {
      const n = normalizeText(`${item[0]} ${c.brand} ${TITLE_SUFFIX[item[1]]}`);
      if (!words.every((w) => n.includes(w))) continue;
      out.push(cvsItemPromotion(c, item));
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** 반경 안 매장 중 행사 목록이 있는 체인의 가장 가까운 지점 */
export function cvsNearby(summaries: CvsSummary[], stores: StoreWithDistance[]): CatalogNearby[] {
  const out: CatalogNearby[] = [];
  const real = stores.filter((s) => !s.sources.includes('sample')).sort((a, b) => a.distance - b.distance);
  for (const c of summaries) {
    const matched = real.filter((s) => matchesBrand(s.name, s.brand, c.brand));
    if (matched.length === 0) continue;
    const nearest = matched[0];
    out.push({
      brand: c.brand,
      storeId: nearest.id,
      storeName: nearest.name,
      distance: nearest.distance,
      storeCount: matched.length,
      count: c.count,
      byKind: c.byKind as Record<string, number>,
      startDate: c.startDate,
      endDate: c.endDate,
    });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

/** 이번 달(한국 시간) 자료만 쓴다. 지난달 목록은 행사가 끝났다 */
export const currentCvs = <T extends { month: string }>(list: T[], today: string): T[] =>
  list.filter((c) => c.month === today.slice(0, 7));
