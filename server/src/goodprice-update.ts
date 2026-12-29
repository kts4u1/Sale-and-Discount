import path from 'node:path';
import type { GoodPriceStore, PriceItem } from '@sale-radar/shared';
import { goodPriceCategory, parseGoodPriceCsv } from './importers.ts';
import { readJson, writeJsonAtomic } from './lib/cache.ts';
import { decodeKoreanText } from './lib/csv.ts';
import { fetchWithTimeout } from './lib/http.ts';

/**
 * 전국 착한가격업소(행정안전부·지자체 지정, 약 1만 3천 곳)를 받는다. 인증키가 필요 없다.
 *
 * - 메뉴·가격: 공공데이터포털 "행정안전부_착한가격업소 현황" 파일 (이용허락범위 제한 없음, 분기마다 갱신, 메뉴 4개까지)
 * - 위치(위도·경도): 착한가격업소 누리집(goodprice.go.kr) 지도. 파일에는 주소만 있어서 이름·주소로 짝을 맞춘다.
 *   누리집의 엑셀 내려받기는 robots.txt 에서 자동 수집을 막고 있어 쓰지 않는다.
 *
 * 자주 바뀌지 않으므로 2주에 한 번만 받고, 실패하면 지난번 자료를 계속 쓴다.
 */

const MAP_URL = 'https://www.goodprice.go.kr/bssh/selectMapData.json';
const DATASET = '3045247';
const DATASET_URL = `https://www.data.go.kr/data/${DATASET}/fileData.do`;
const DOWNLOAD_INFO_URL = 'https://www.data.go.kr/tcs/dss/selectFileDataDownload.do?recommendDataYn=Y';
const DOWNLOAD_URL = 'https://www.data.go.kr/cmm/cmm/fileDownload.do';

export type Box = [south: number, west: number, north: number, east: number];
/** 제주 ~ 강원 북단, 서해 ~ 울릉도 */
const KOREA: Box = [33, 124.5, 38.8, 131];
/** 이보다 작은 칸도 묶음으로 오면 그만 나눈다 (약 200m) */
const MIN_BOX_DEG = 0.002;
/** 이보다 적으면 제대로 받지 못한 것으로 본다 */
const MIN_STORES = 1000;
/** 1원, 6원처럼 잘못 적힌 가격은 버린다 */
const MIN_PRICE = 50;

/** 지도에서 받은 업소 하나 */
export interface MapStore {
  id: string;
  name: string;
  lat: number;
  lng: number;
  category?: string;
  address?: string;
  phone?: string;
  item?: PriceItem;
}

interface MapResponse {
  mode?: string;
  items?: Record<string, unknown>[];
  clusters?: { clusterCnt?: number | string }[];
}

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();
const clean = (v: unknown) =>
  text(v)
    .replace(/\(\s*\)/g, '')
    .replace(/&?amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

/** 가게 전화만 쓰고, 개인 휴대전화 번호는 싣지 않는다 */
export function publicPhone(v: unknown): string | undefined {
  const p = text(v);
  const digits = p.replace(/\D/g, '');
  return digits.length >= 8 && !/^01[016789]/.test(digits) ? p : undefined;
}

export function parseMapStore(r: Record<string, unknown>): MapStore | undefined {
  const id = text(r.bsshSn);
  const name = clean(r.bsshNm);
  const lat = Number(r.lat);
  const lng = Number(r.lot);
  if (!id || !name || !(lat > 32.5 && lat < 39 && lng > 124 && lng < 132)) return undefined;
  const code = Number(r.indutyCd);
  const menu = clean(r.menuNm);
  const price = Number(text(r.menuPc).replace(/[^\d]/g, ''));
  return {
    id,
    name,
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    category: (code >= 10 && code <= 17 ? '한식' : clean(r.indutyNm).replace(/^-$/, '')) || undefined,
    address: clean(r.roadNm) || clean(r.roadNmAddr) || undefined,
    phone: publicPhone(r.bsshTelno),
    item: menu && price >= MIN_PRICE ? { name: menu, price } : undefined,
  };
}

/** 칸 하나를 물어보고, 업소가 많아 묶음(cluster)으로 오면 넷으로 나눠 다시 묻는다 */
export async function crawlMap(ask: (box: Box) => Promise<MapResponse>, start: Box = KOREA): Promise<MapStore[]> {
  const found = new Map<string, MapStore>();
  const queue: Box[] = [start];
  while (queue.length > 0) {
    const box = queue.shift()!;
    const res = await ask(box);
    if (res.mode === 'point') {
      for (const r of res.items ?? []) {
        const s = parseMapStore(r);
        if (s) found.set(s.id, s);
      }
      continue;
    }
    if (res.mode !== 'cluster') throw new Error(`알 수 없는 지도 응답 (${res.mode ?? '없음'})`);
    const [s, w, n, e] = box;
    if (!res.clusters?.length || n - s < MIN_BOX_DEG) continue;
    const midLat = (s + n) / 2;
    const midLng = (w + e) / 2;
    queue.push([s, w, midLat, midLng], [s, midLng, midLat, e], [midLat, w, n, midLng], [midLat, midLng, n, e]);
  }
  return [...found.values()];
}

/* ------------------------------ 짝 맞추기 ------------------------------ */

const compact = (s: string) =>
  s
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^0-9a-z가-힣]/g, '');

/** "서울특별시 노원구 동일로 1353 (상계동) 지하 1층" → "동일로1353" */
export function roadKey(address: string | undefined): string | undefined {
  const m = (address ?? '').match(/([가-힣0-9·.]+(?:대로|로|길))\s*((?:\d+(?:번)?(?:[가-힣])?길)?)\s*(\d+(?:-\d+)?)/);
  return m ? `${m[1]}${m[2]}${m[3]}`.replace(/[·.\s]/g, '') : undefined;
}

type CsvStore = ReturnType<typeof parseGoodPriceCsv>[number]['store'];

/**
 * 파일(메뉴·가격)과 지도(위치)를 합친다. 이름과 도로명 주소가 모두 같은 것끼리만 짝을 맞춘다.
 * 지도에만 있는 곳(새로 지정됨)은 지도의 대표 메뉴를 쓰고, 파일에만 있는 곳은 위치를 몰라 뺀다.
 */
export function joinGoodPrice(csv: CsvStore[], map: MapStore[]): { stores: GoodPriceStore[]; matched: number } {
  const byKey = new Map<string, CsvStore>();
  for (const s of csv) {
    const road = roadKey(s.address);
    if (road) byKey.set(`${compact(s.name)}|${road}`, s);
  }
  let matched = 0;
  const stores = map.map((m): GoodPriceStore => {
    const road = roadKey(m.address);
    const row = road ? byKey.get(`${compact(m.name)}|${road}`) : undefined;
    if (row) matched++;
    const detail = row?.categoryDetail ?? m.category;
    const menu = (row?.items ?? []).filter((i) => i.price >= MIN_PRICE);
    const items = menu.length > 0 ? menu : m.item ? [m.item] : [];
    return {
      id: `gp${m.id}`,
      name: m.name,
      category: goodPriceCategory(`${detail ?? ''} ${m.name}`),
      ...(detail ? { categoryDetail: detail } : {}),
      lat: m.lat,
      lng: m.lng,
      ...(m.address ? { address: m.address } : {}),
      ...(m.phone ? { phone: m.phone } : {}),
      items,
    };
  });
  return { stores, matched };
}

/* --------------------------------- 받기 --------------------------------- */

export interface GoodPriceData {
  /** 받은 시각 (ISO) */
  fetchedAt: string;
  /** 메뉴·가격 파일의 기준일 */
  baseDate?: string;
  stores: GoodPriceStore[];
}

export interface LoadGoodPriceOptions {
  rawDir: string;
  /** 새로 받지 않고 보관한 자료만 */
  offline?: boolean;
  maxAgeMs?: number;
  delayMs?: number;
  retryDelayMs?: number;
  budgetMs?: number;
  userAgent?: string;
  log?: (m: string) => void;
}

/** 전국 착한가격업소. 한 번도 받지 못했으면 null */
export async function loadGoodPrice(options: LoadGoodPriceOptions): Promise<GoodPriceData | null> {
  const log = options.log ?? (() => {});
  const file = path.join(options.rawDir, 'goodprice.json');
  const saved = await readJson<GoodPriceData>(file).catch(() => undefined);
  const age = saved ? Date.now() - Date.parse(saved.fetchedAt) : Infinity;
  if (options.offline || age < (options.maxAgeMs ?? 14 * 86_400_000)) return saved ?? null;

  const delay = options.delayMs ?? 300;
  const deadline = Date.now() + (options.budgetMs ?? 20 * 60_000);
  let requests = 0;
  /** 두 사이트 모두 가끔 연결을 끊어서 몇 번 다시 한다 */
  const request = async (url: string, form?: Record<string, string>): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      if (Date.now() > deadline) throw new Error('시간이 너무 오래 걸려 그만둡니다');
      if (requests++ > 0 && delay > 0) await new Promise((r) => setTimeout(r, delay));
      try {
        return await fetchWithTimeout(url, {
          timeoutMs: 40_000,
          headers: {
            'User-Agent': options.userAgent ?? 'Mozilla/5.0 (compatible; SaleRadar/1.0)',
            ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}),
          },
          ...(form ? { method: 'POST', body: new URLSearchParams(form).toString() } : {}),
        });
      } catch (err) {
        if (attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, (options.retryDelayMs ?? 2000) * (attempt + 1)));
      }
    }
  };

  try {
    const map = await crawlMap(async ([swLat, swLng, neLat, neLng]) => {
      const res = await request(MAP_URL, {
        swLat: String(swLat),
        swLng: String(swLng),
        neLat: String(neLat),
        neLng: String(neLng),
        level: '3',
      });
      return (await res.json()) as MapResponse;
    });
    if (map.length < MIN_STORES) throw new Error(`업소를 ${map.length}곳밖에 찾지 못했습니다`);

    // 메뉴·가격 파일은 실패해도 지도에 있는 대표 메뉴로 만든다
    let csv: CsvStore[] = [];
    let baseDate: string | undefined;
    try {
      const page = await (await request(DATASET_URL)).text();
      const pk = page.match(/fn_fileDataDown\('\d+',\s*'(uddi:[^']+)'/)?.[1];
      if (!pk) throw new Error('내려받기 주소를 찾지 못했습니다');
      const info = (await (
        await request(DOWNLOAD_INFO_URL, { publicDataPk: DATASET, publicDataDetailPk: pk, fileDetailSn: '1' })
      ).json()) as { atchFileId?: string; fileDetailSn?: string; fileDataRegistVO?: { orginlFileNm?: string } };
      if (!info.atchFileId) throw new Error('파일 번호가 없습니다');
      const query = new URLSearchParams({ atchFileId: info.atchFileId, fileDetailSn: info.fileDetailSn ?? '1' });
      const buf = new Uint8Array(await (await request(`${DOWNLOAD_URL}?${query}`)).arrayBuffer());
      csv = parseGoodPriceCsv(decodeKoreanText(buf)).map((r) => r.store);
      const day = info.fileDataRegistVO?.orginlFileNm?.match(/(20\d{2})(\d{2})(\d{2})/);
      if (day) baseDate = `${day[1]}-${day[2]}-${day[3]}`;
    } catch (err) {
      log(`::warning::착한가격업소 메뉴 파일을 받지 못해 대표 메뉴만 씁니다: ${(err as Error).message}`);
    }

    const { stores, matched } = joinGoodPrice(csv, map);
    const data: GoodPriceData = {
      fetchedAt: new Date().toISOString(),
      ...(baseDate ? { baseDate } : {}),
      // 가격을 모르는 곳은 보여 줄 것이 없어 뺀다
      stores: stores.filter((s) => s.items.length > 0),
    };
    await writeJsonAtomic(file, data);
    log(
      `착한가격업소 ${data.stores.length.toLocaleString()}곳 받음 (메뉴 파일 ${csv.length.toLocaleString()}곳 중 ` +
        `${matched.toLocaleString()}곳과 짝 맞춤, ${requests}번 요청)`,
    );
    return data;
  } catch (err) {
    log(
      `::warning::착한가격업소를 받지 못했습니다${saved ? ' (지난번 자료를 씁니다)' : ''}: ${(err as Error).message}`,
    );
    return saved ?? null;
  }
}
