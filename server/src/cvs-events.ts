import path from 'node:path';
import { currentCvs, kstNow, monthRange, type CvsCatalog, type CvsItemTuple, type CvsKind } from '@sale-radar/shared';
import { readJson, writeJsonAtomic } from './lib/cache.ts';
import { fetchText } from './lib/http.ts';

/**
 * 편의점 본사 홈페이지의 "이달의 행사 상품" 목록을 받는다 (하루 한 번, 업데이트 작업에서).
 *
 * - 이마트24: 확인된 방식. 해외 서버(GitHub Actions)에서도 받아진다.
 * - CU, 세븐일레븐: 한국 밖에서는 접속을 막는 경우가 많아 시도만 하고, 실패하면 조용히 건너뛴다.
 *   (서버를 한국에서 돌리면 받아질 수 있다)
 * - GS25: 홈페이지 개편으로 행사 상품 목록 페이지가 없어졌다.
 *
 * 행사는 달마다 바뀌므로 받은 목록은 그 달에만 쓴다. 월초에 지난달 목록이 그대로 있으면 바뀔 때까지 쓰지 않는다.
 * 받기에 실패하면 같은 달에 받아 둔 목록을 쓴다.
 */

export interface CvsFetchContext {
  get: (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => Promise<string>;
  log: (m: string) => void;
}

export interface CvsFetcher {
  brand: string;
  sourceUrl: string;
  /** 실패가 흔한 곳(해외 접속 차단)은 경고 대신 안내만 */
  optional?: boolean;
  fetch: (ctx: CvsFetchContext) => Promise<CvsItemTuple[]>;
}

/* --------------------------------- 공통 --------------------------------- */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** 태그를 지우고 공백을 정리한 글자 */
export function htmlText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (ENTITIES[e]) return ENTITIES[e];
      if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
      if (e.startsWith('#')) return String.fromCodePoint(Number(e.slice(1)));
      return m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** "12,400 원" → 12400 */
export const priceOf = (s: string | undefined): number => Number((s ?? '').replace(/[^\d]/g, '')) || 0;

/** "1 + 1", "2+1", "덤", "할인" 같은 표시 → 행사 종류 */
export function kindOf(label: string): CvsKind | undefined {
  const t = label.replace(/\s+/g, '');
  const plus = t.match(/([123])\+1/);
  if (plus) return `${plus[1]}+1` as CvsKind;
  if (/골라|골라담기/.test(t)) return 'pick';
  if (/덤|증정|사은/.test(t)) return 'gift';
  if (/세일|할인|sale/i.test(t)) return 'sale';
  return undefined;
}

const firstMatch = (html: string, re: RegExp) => html.match(re)?.[1];

/* -------------------------------- 이마트24 -------------------------------- */

const EMART24_KIND: Record<string, CvsKind> = { onepl: '1+1', twopl: '2+1', tripl: '3+1', sale: 'sale', gola: 'pick' };

/** 이마트24 행사 상품 페이지(HTML) → 상품 목록 */
export function parseEmart24(html: string): { items: CvsItemTuple[]; total?: number; pageSize?: number } {
  const items: CvsItemTuple[] = [];
  const blocks = html.split('class="itemWrap"').slice(1);
  for (const block of blocks) {
    const badge = block.match(/<span class="([a-z]+) floatR">([^<]*)<\/span>/);
    const kind = (badge && (EMART24_KIND[badge[1]] ?? kindOf(badge[2]))) || undefined;
    const name = htmlText(firstMatch(block, /class="itemtitle">([\s\S]*?)<\/div>/) ?? '');
    if (!kind || !name) continue;
    const price = priceOf(firstMatch(block, /class="price">([^<]*)</));
    const original = priceOf(firstMatch(block, /class="priceOff">([^<]*)</));
    const img = firstMatch(block, /<img[^>]*\ssrc="(https?:\/\/[^"]+)"/) ?? '';
    items.push([name, kind, price, original > price ? original : 0, /placeholder/i.test(img) ? '' : img]);
  }
  const total = Number(firstMatch(html, /totalCount\s*=\s*"(\d+)"/)) || undefined;
  const pageSize = Number(firstMatch(html, /pageLength\s*=\s*"(\d+)"/)) || undefined;
  return { items, total, pageSize };
}

export const emart24: CvsFetcher = {
  brand: '이마트24',
  sourceUrl: 'https://emart24.co.kr/goods/event',
  async fetch({ get }) {
    const url = (page: number) => `https://emart24.co.kr/goods/event?search=&page=${page}&category_seq=&align=`;
    const first = parseEmart24(await get(url(1)));
    const pages = Math.min(300, Math.ceil((first.total ?? first.items.length) / (first.pageSize ?? 20)));
    const items = [...first.items];
    for (let page = 2; page <= pages; page++) {
      const r = parseEmart24(await get(url(page)));
      if (r.items.length === 0) break;
      items.push(...r.items);
    }
    return items;
  },
};

/* ---------------------------------- CU ---------------------------------- */

/** CU 행사 상품 목록(plusAjax.do 의 HTML 조각) → 상품 목록 */
export function parseCu(html: string): CvsItemTuple[] {
  const items: CvsItemTuple[] = [];
  for (const block of html.split(/<li class="prod_list/).slice(1)) {
    const name = htmlText(firstMatch(block, /class="name">([\s\S]*?)<\/div>/) ?? '');
    const badge = htmlText(firstMatch(block, /class="badge">([\s\S]*?)<\/div>/) ?? '');
    const kind = kindOf(badge);
    if (!name || !kind) continue;
    const price = priceOf(htmlText(firstMatch(block, /class="price">([\s\S]*?)<\/div>/) ?? ''));
    let img = firstMatch(block, /<img[^>]*\ssrc="([^"]+)"/) ?? '';
    if (img.startsWith('//')) img = `https:${img}`;
    items.push([name, kind, price, 0, /^https?:/.test(img) ? img : '']);
  }
  return items;
}

export const cu: CvsFetcher = {
  brand: 'CU',
  sourceUrl: 'https://cu.bgfretail.co.kr/event/plus.do',
  optional: true,
  async fetch({ get }) {
    const items: CvsItemTuple[] = [];
    for (let page = 1; page <= 200; page++) {
      const html = await get('https://cu.bgfretail.co.kr/event/plusAjax.do', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: `pageIndex=${page}&listType=1&searchCondition=&user_id=`,
      });
      const list = parseCu(html);
      if (list.length === 0) break;
      items.push(...list);
    }
    return items;
  },
};

/* ------------------------------- 세븐일레븐 ------------------------------- */

const SEVEN_TABS: [number, CvsKind][] = [
  [1, '1+1'],
  [2, '2+1'],
  [3, 'gift'],
  [4, 'sale'],
];

/** 세븐일레븐 행사 상품 목록(listMoreAjax.asp 의 HTML 조각) → 상품 목록 */
export function parseSeven(html: string, kind: CvsKind): CvsItemTuple[] {
  const items: CvsItemTuple[] = [];
  for (const block of html.split(/class="pic_product"/).slice(1)) {
    const name = htmlText(firstMatch(block, /class="name">([\s\S]*?)<\/div>/) ?? '');
    if (!name) continue;
    const price = priceOf(htmlText(firstMatch(block, /class="price">([\s\S]*?)<\/div>/) ?? ''));
    let img = firstMatch(block, /<img[^>]*\ssrc="([^"]+)"/) ?? '';
    if (img.startsWith('/')) img = `https://www.7-eleven.co.kr${img}`;
    items.push([name, kind, price, 0, /^https?:/.test(img) && !/noimg|blank/i.test(img) ? img : '']);
  }
  return items;
}

export const seven: CvsFetcher = {
  brand: '세븐일레븐',
  sourceUrl: 'https://www.7-eleven.co.kr/product/presentList.asp',
  optional: true,
  async fetch({ get }) {
    const items: CvsItemTuple[] = [];
    for (const [tab, kind] of SEVEN_TABS) {
      for (let page = 1; page <= 100; page++) {
        const html = await get(
          `https://www.7-eleven.co.kr/product/listMoreAjax.asp?intPageSize=50&intCurrPage=${page}&pTab=${tab}`,
        );
        const list = parseSeven(html, kind);
        if (list.length === 0) break;
        items.push(...list);
      }
    }
    return items;
  },
};

export const CVS_FETCHERS: CvsFetcher[] = [emart24, cu, seven];

/* --------------------------------- 받기 --------------------------------- */

export interface LoadCvsOptions {
  rawDir: string;
  fetchers: CvsFetcher[];
  /** 새로 받지 않고 보관한 목록만 */
  offline?: boolean;
  /** 오늘 (한국 시간 YYYY-MM-DD, 테스트용) */
  today?: string;
  userAgent?: string;
  /** 요청 사이 쉬는 시간 (홈페이지에 부담을 주지 않게) */
  delayMs?: number;
  timeoutMs?: number;
  log?: (m: string) => void;
}

interface CvsCache {
  catalogs: Record<string, CvsCatalog>;
}

/** 지점마다 붙일 목록은 적어도 이만큼은 있어야 제대로 받은 것으로 본다 */
const MIN_ITEMS = 10;
/** 달이 바뀌고 며칠 동안은 홈페이지에 지난달 목록이 그대로 있을 수 있다 */
const LATE_SWITCH_DAYS = 5;

/** 거의 다(98% 이상) 같은 목록인지 */
function sameList(a: CvsItemTuple[], b: CvsItemTuple[]): boolean {
  const keys = new Set(b.map((i) => `${i[0]}|${i[1]}`));
  const same = a.filter((i) => keys.has(`${i[0]}|${i[1]}`)).length;
  return same >= Math.max(a.length, b.length) * 0.98;
}

export async function loadCvsCatalogs(options: LoadCvsOptions): Promise<CvsCatalog[]> {
  const log = options.log ?? (() => {});
  const file = path.join(options.rawDir, 'cvs-events.json');
  const cache: CvsCache = (await readJson<CvsCache>(file).catch(() => undefined)) ?? { catalogs: {} };
  cache.catalogs ??= {};
  const today = options.today ?? kstNow().date;
  const month = today.slice(0, 7);
  const delay = options.delayMs ?? 250;

  if (!options.offline) {
    for (const f of options.fetchers) {
      let requests = 0;
      const get: CvsFetchContext['get'] = async (url, init) => {
        if (requests++ > 0 && delay > 0) await new Promise((r) => setTimeout(r, delay));
        const opts = {
          ...init,
          headers: {
            'User-Agent': options.userAgent ?? 'Mozilla/5.0 (compatible; SaleRadar/1.0)',
            Accept: 'text/html,*/*',
            ...init?.headers,
          },
          timeoutMs: options.timeoutMs ?? 20_000,
        };
        try {
          return await fetchText(url, opts);
        } catch {
          // 한 번만 다시
          await new Promise((r) => setTimeout(r, 1500));
          return fetchText(url, opts);
        }
      };
      const started = Date.now();
      try {
        const items = dedupe(await f.fetch({ get, log }));
        if (items.length < MIN_ITEMS)
          throw new Error(`행사 상품을 ${items.length}개밖에 찾지 못했습니다 (페이지 모양이 바뀌었을 수 있음)`);
        const last = cache.catalogs[f.brand];
        if (last && last.month !== month && Number(today.slice(8)) <= LATE_SWITCH_DAYS && sameList(items, last.items))
          throw new Error('홈페이지가 아직 지난달 목록입니다');
        cache.catalogs[f.brand] = {
          brand: f.brand,
          month,
          ...monthRange(month),
          fetchedAt: new Date().toISOString(),
          sourceUrl: f.sourceUrl,
          items,
        };
        log(
          `편의점 행사: ${f.brand} ${items.length.toLocaleString()}개 (${requests}번 요청, ${Math.round((Date.now() - started) / 1000)}초)`,
        );
      } catch (err) {
        const kept = cache.catalogs[f.brand]?.month === month ? ' · 이번 달에 받아 둔 목록을 씁니다' : '';
        const msg = `편의점 행사: ${f.brand} 받지 못함 (${(err as Error).message.slice(0, 160)})${kept}`;
        log(f.optional ? msg : `::warning::${msg}`);
      }
    }
    await writeJsonAtomic(file, cache);
  }
  return currentCvs(Object.values(cache.catalogs), today);
}

/** 같은 상품·같은 행사가 여러 번 나오면 하나만 */
function dedupe(items: CvsItemTuple[]): CvsItemTuple[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const key = `${i[0]}|${i[1]}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
