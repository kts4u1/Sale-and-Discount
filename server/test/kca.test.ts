import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CvsFile, KcaManifest, KcaTileFile, PriceHistoryFile } from '@sale-radar/shared';
import type { CvsFetcher } from '../src/cvs-events.ts';
import { updateKcaSnapshot } from '../src/kca-update.ts';
import { KcaApiError, KcaSource, normalizeServiceKey } from '../src/sources/kca.ts';

const wrap = (tag: string, items: Record<string, string>[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><response><result>${items
    .map(
      (i) =>
        `<${tag}>${Object.entries(i)
          .map(([k, v]) => `<${k}>${v}</${k}>`)
          .join('')}</${tag}>`,
    )
    .join('')}</result><resultCode>00</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></response>`;

const STORE_TAG = 'iros.openapi.service.vo.entpInfoVO';
const PRICE_TAG = 'iros.openapi.service.vo.goodPriceVO';

const stores: Record<string, string>[] = [
  {
    entpId: '1',
    entpName: '이마트 역삼점',
    entpTypeCode: 'LM',
    xMapCoord: '127.0280',
    yMapCoord: '37.4985',
    roadAddrBasic: '서울특별시 강남구 역삼로 1',
  },
  // 좌표가 다른 좌표계 → 주소로 찾는다
  {
    entpId: '2',
    entpName: 'GS25 강남점',
    entpTypeCode: 'CS',
    xMapCoord: '202345.1',
    yMapCoord: '444123.9',
    roadAddrBasic: '서울특별시 강남구 강남대로 2',
  },
  { entpId: '3', entpName: '부산 먼 마트', entpTypeCode: 'SM', xMapCoord: '129.07', yMapCoord: '35.17' },
  // 본사: 전국 공통 가격 → 지도에 올리지 않고 주변 CU 매장에 붙인다
  {
    entpId: '4',
    entpName: 'CU(본사)',
    entpTypeCode: 'CS',
    xMapCoord: '',
    yMapCoord: '',
    roadAddrBasic: '서울특별시 강남구 테헤란로 405',
  },
];
const products: Record<string, string>[] = [
  { goodId: '10', goodName: '흰우유 1L', goodTotalCnt: '1000', goodTotalDivCode: 'ML' },
  { goodId: '20', goodName: '라면 5입' },
];

const TODAY = '2026-10-24'; // 토요일 → 최신 조사일 10/23(금)

/** 조사일 → 상품 → 판매점별 가격 */
const PRICES: Record<string, Record<string, [string, number, Record<string, string>?][]>> = {
  '20261023': {
    '10': [
      ['1', 2200, { goodDcYn: 'Y', goodDcStartDay: '20261020', goodDcEndDay: '20991231' }],
      ['2', 2900, { plusoneYn: 'Y' }],
      ['3', 2500],
    ],
    '20': [
      ['1', 4500],
      ['2', 4980],
      ['4', 1800, { plusoneYn: 'Y' }],
    ],
  },
  '20261016': {
    '10': [
      ['1', 2800],
      ['2', 2900],
    ],
    // 이마트 역삼점 라면: 4,900 → 4,500 (할인 표시 없이 가격인하), GS25 는 그대로
    '20': [
      ['1', 4900],
      ['2', 4980],
    ],
  },
};

describe('참가격 하루 한 번 업데이트', () => {
  let dir: string;
  let outDir: string;
  let rawDir: string;
  const calls: string[] = [];
  let failKey = false;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kca-'));
    outDir = path.join(dir, 'public', 'data', 'kca');
    rawDir = path.join(dir, '.kca-raw');
    calls.length = 0;
    failKey = false;
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = new URL(String(input));
      const op = url.pathname.split('/').pop()!;
      calls.push(op);
      if (failKey) {
        return new Response(
          '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>',
        );
      }
      if (op === 'getStoreInfoSvc.do') return new Response(wrap(STORE_TAG, stores));
      if (op === 'getProductInfoSvc.do') return new Response(wrap('item', products));
      if (op === 'getProductPriceInfoSvc') {
        const day = url.searchParams.get('goodInspectDay')!;
        const goodId = url.searchParams.get('goodId')!;
        const rows = (PRICES[day]?.[goodId] ?? []).map(([entpId, price, extra]) => ({
          goodInspectDay: day,
          entpId,
          goodId,
          goodPrice: String(price),
          plusoneYn: 'N',
          goodDcYn: 'N',
          ...extra,
        }));
        return new Response(wrap(PRICE_TAG, rows));
      }
      if (url.host === 'overpass.test') {
        // 체인 매장 위치 (CSV): 역삼 근처 CU 2곳 + 이마트 역삼점과 같은 곳(조사 매장과 겹쳐서 빠져야 함) + 관계없는 가게
        const rows = [
          ['node', '11', '37.4990', '127.0300', 'CU', 'CU', '역삼센터점', ''],
          ['node', '12', '37.5020', '127.0250', 'CU 강남점', '', '', ''],
          ['node', '13', '37.4985', '127.0281', '이마트', '이마트', '', ''],
          ['node', '14', '37.4986', '127.0282', '동네 슈퍼', '', '', ''],
        ];
        const many = Array.from({ length: 1000 }, (_, i) => [
          'node',
          String(1000 + i),
          '35.1',
          '129.0',
          'GS25',
          'GS25',
          '',
          '',
        ]);
        return new Response([...rows, ...many].map((r) => r.join('\t')).join('\n'));
      }
      return new Response('not found', { status: 404 });
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  const run = (extra: Partial<Parameters<typeof updateKcaSnapshot>[0]> = {}) =>
    updateKcaSnapshot({
      key: 'abc%2Bdef',
      baseUrl: 'https://example.test/svc',
      outDir,
      rawDir,
      today: TODAY,
      retryDelayMs: 1,
      geocode: async (addr) => (addr.includes('강남대로') ? { lat: 37.499, lng: 127.029 } : null),
      log: () => {},
      ...extra,
    });

  it('전국 가격을 받아 격자 파일로 만든다', async () => {
    const r = await run();
    expect(r.fetchedPrices).toBe(true);
    expect(r.geocoded).toBe(1);
    expect(r.manifest).toMatchObject({
      inspectDay: '2026-10-23',
      prevInspectDay: '2026-10-16',
      totals: { stores: 4, located: 3, brands: 1, products: 2, prices: 6, discounts: 1, onePlusOne: 2 },
    });
    const saved = JSON.parse(await readFile(path.join(outDir, 'manifest.json'), 'utf8')) as KcaManifest;
    expect(saved.versions['products.json']).toMatch(/^[0-9a-f]{10}$/);
    // 강남 2곳은 같은 격자, 부산은 다른 격자
    expect(Object.keys(saved.tiles)).toHaveLength(2);
    const seoulKey = Object.entries(saved.tiles).find(([, n]) => n === 2)![0];
    const tile = JSON.parse(await readFile(path.join(outDir, 't', `${seoulKey}.json`), 'utf8')) as KcaTileFile;
    const emart = tile.stores.find((s) => s.id === '1')!;
    // [상품, 가격, 표시, 할인시작, 할인끝, 지난주 정상가]
    expect(emart.prices).toEqual([
      ['10', 2200, 1, '2026-10-20', '2099-12-31', 2800],
      ['20', 4500, 0],
    ]);
    expect(tile.stores.find((s) => s.id === '2')).toMatchObject({
      lat: 37.499,
      category: 'convenience',
      brand: 'GS25',
    });
    // 원자료 보관
    expect(existsSync(path.join(rawDir, 'prices-2026-10-23.json'))).toBe(true);
    expect(existsSync(path.join(rawDir, 'geocode.json'))).toBe(true);
  });

  it('본사 가격은 지도 대신 브랜드 행사로', async () => {
    await run();
    const brands = JSON.parse(await readFile(path.join(outDir, 'brands.json'), 'utf8'));
    expect(brands.stores).toEqual([
      {
        id: '4',
        name: 'CU(본사)',
        brand: 'CU',
        category: 'convenience',
        typeLabel: '편의점',
        prices: [['20', 1800, 2, null, null]],
      },
    ]);
    const promos = await new KcaSource(outDir).brandPromotions();
    expect(promos).toHaveLength(1);
    expect(promos[0]).toMatchObject({
      brand: 'CU',
      type: 'one_plus_one',
      price: 1800,
      productName: '라면 5입',
      source: 'kca',
    });
  });

  it('지난 조사가 2주 전이어도 정상가를 찾는다', async () => {
    const saved = PRICES['20261016'];
    delete PRICES['20261016'];
    PRICES['20261009'] = saved;
    try {
      const r = await run();
      expect(r.manifest.prevInspectDay).toBe('2026-10-09');
      const tile = JSON.parse(
        await readFile(
          path.join(outDir, 't', `${Object.keys(r.manifest.tiles).find((k) => r.manifest.tiles[k] === 2)}.json`),
          'utf8',
        ),
      ) as KcaTileFile;
      expect(tile.stores.find((s) => s.id === '1')!.prices[0]).toEqual([
        '10',
        2200,
        1,
        '2026-10-20',
        '2099-12-31',
        2800,
      ]);
    } finally {
      delete PRICES['20261009'];
      PRICES['20261016'] = saved;
    }
  });

  it('할인 표시가 없어도 지난 조사보다 내린 가격은 가격인하로', async () => {
    // 10/16 을 최신으로 한 번 받아 두면(전국 자료) 다음 주에 비교할 수 있다
    await run({ today: '2026-10-17' });
    const r = await run();
    expect(r.manifest.prevInspectDay).toBe('2026-10-16');
    expect(r.manifest.totals.priceDrops).toBe(1);
    const src = new KcaSource(outDir);
    const res = await src.deals({ lat: 37.4985, lng: 127.028 }, 500);
    const drop = res!.deals.find((d) => d.type === 'price_drop')!;
    expect(drop).toMatchObject({
      title: '라면 5입 가격인하',
      salePrice: 4500,
      originalPrice: 4900,
      storeId: 'kca:1',
    });
    expect(drop.description).toContain('4,900원 → 이번(2026-10-23) 4,500원');
    // GS25 라면(4,980 그대로)은 행사가 아니다
    expect(res!.deals.filter((d) => d.productName === '라면 5입')).toHaveLength(1);
  });

  it('편의점 이달의 행사 목록을 함께 넣고, 검색어가 있을 때 주변 지점에 붙인다', async () => {
    const fake: CvsFetcher = {
      brand: 'CU',
      sourceUrl: 'https://cu.example/event',
      fetch: async () =>
        Array.from({ length: 12 }, (_, i) => [
          i === 0 ? '코카콜라 500ml' : `과자 ${i}`,
          i % 2 ? '2+1' : '1+1',
          2000,
          0,
          `https://img.example/p/${i}.jpg`,
        ]),
    };
    const r = await run({ cvsFetchers: [fake], overpassEndpoints: ['https://overpass.test/api'] });
    expect(r.manifest.cvs).toEqual([
      expect.objectContaining({ brand: 'CU', month: '2026-10', count: 12, byKind: { '1+1': 6, '2+1': 6 } }),
    ]);
    const file = JSON.parse(await readFile(path.join(outDir, 'cvs.json'), 'utf8')) as CvsFile;
    expect(file.catalogs[0].imageBase).toBe('https://img.example/p/');
    expect(file.catalogs[0].items[0]).toEqual(['코카콜라 500ml', '1+1', 2000, 0, '0.jpg']);

    vi.useFakeTimers({ now: new Date('2026-10-24T03:00:00Z'), toFake: ['Date'] });
    try {
      const src = new KcaSource(outDir);
      const hits = await src.cvsSearch('콜라');
      expect(hits).toEqual([
        expect.objectContaining({
          brand: 'CU',
          type: 'one_plus_one',
          title: '코카콜라 500ml 1+1',
          startDate: '2026-10-01',
          endDate: '2026-10-31',
          imageUrl: 'https://img.example/p/0.jpg',
          source: 'cvs',
        }),
      ]);
      expect((await src.catalog('CU'))?.items).toHaveLength(12);
    } finally {
      vi.useRealTimers();
    }
  });

  it('다른 시·군·구로 잘못 찾은 좌표는 버리고, 변환기가 바뀌면 다시 찾는다', async () => {
    const wrong = await run({
      geocoderName: 'OpenStreetMap',
      geocode: async () => ({ lat: 37.6, lng: 127.0, address: '서울특별시 강북구 어딘가' }),
    });
    expect(wrong.geocoded).toBe(0);
    expect(wrong.unlocated).toBe(1);
    // 같은 변환기로는 일주일 동안 다시 묻지 않는다
    let asked = 0;
    await run({ geocoderName: 'OpenStreetMap', geocode: async () => (asked++, null) });
    expect(asked).toBe(0);
    // 카카오로 바뀌면 다시 찾는다
    const fixed = await run({
      geocoderName: '카카오',
      geocode: async (a) =>
        a.includes('강남대로') ? { lat: 37.499, lng: 127.029, address: '서울특별시 강남구 강남대로 2' } : null,
    });
    expect(fixed.geocoded).toBe(1);
    expect(fixed.unlocated).toBe(0);
  });

  it('전국 체인 매장 위치를 받아 본사 행사를 주변 같은 브랜드 매장에 붙인다', async () => {
    const r = await run({ overpassEndpoints: ['https://overpass.test/api/interpreter'] });
    expect(r.manifest.chainTiles).toBeDefined();
    const kca = new KcaSource(outDir);
    const near = await kca.chainStores({ lat: 37.4979, lng: 127.0276 }, 1000);
    // CU 2곳만 (이마트는 조사 매장과 같은 지점이라 빠지고, 브랜드가 아닌 가게도 빠짐)
    expect(near.map((s) => s.name).sort()).toEqual(['CU 강남점', 'CU 역삼센터점']);
    expect(near[0]).toMatchObject({ brand: 'CU', category: 'convenience', sources: ['osm'] });
    // 다음 실행은 7일 안이라 다시 받지 않는다
    calls.length = 0;
    await run({ overpassEndpoints: ['https://overpass.test/api/interpreter'] });
    expect(calls.filter((c) => c === 'interpreter')).toHaveLength(0);
  });

  it('이미 받아 둔 조사일이면 가격을 다시 받지 않는다', async () => {
    await run();
    const first = calls.filter((c) => c === 'getProductPriceInfoSvc').length;
    calls.length = 0;
    const r = await run();
    expect(r.fetchedPrices).toBe(false);
    // 다음 날 실행: 판매점·상품 목록 2번만 (조사일 확인도 보관본으로)
    expect(calls).toEqual(['getStoreInfoSvc.do', 'getProductInfoSvc.do']);
    expect(first).toBeGreaterThan(2);
  });

  describe('일부 판매점이 빠진 조사', () => {
    const full = PRICES['20261023'];
    const before = PRICES['20261016'];
    beforeEach(async () => {
      // 10/16 조사: 판매점 4곳 (이마트 우유는 끝난 할인, 부산 우유는 아직 안 끝난 할인)
      PRICES['20261016'] = {
        '10': [
          ['1', 2800],
          ['2', 2700, { goodDcYn: 'Y', goodDcStartDay: '20261010', goodDcEndDay: '20261020' }],
          ['3', 2400, { goodDcYn: 'Y', goodDcStartDay: '20261010', goodDcEndDay: '20991231' }],
        ],
        '20': [
          ['1', 4900],
          ['2', 4980, { plusoneYn: 'Y' }],
          ['4', 1900],
        ],
      };
      await run({ today: '2026-10-17' });
      // 10/23 조사: 이마트 역삼점만 있음
      PRICES['20261023'] = { '10': [full['10'][0]], '20': [full['20'][0]] };
    });
    afterEach(() => {
      PRICES['20261016'] = before;
      PRICES['20261023'] = full;
    });
    const allStores = async (m: KcaManifest) => {
      const tiles = await Promise.all(
        Object.keys(m.tiles).map((k) => readFile(path.join(outDir, 't', `${k}.json`), 'utf8')),
      );
      return new Map(tiles.flatMap((t) => (JSON.parse(t) as KcaTileFile).stores).map((s) => [s.id, s]));
    };

    it('빠진 판매점은 지난 조사 가격을 조사일과 함께 쓰고, 끝난 할인은 뺀다', async () => {
      const { manifest } = await run();
      expect(manifest).toMatchObject({ inspectDay: '2026-10-23', totals: { stores: 4, located: 3, carried: 3 } });
      const stores = await allStores(manifest);
      expect(stores.get('1')!.inspectDay).toBeUndefined();
      // 우유 할인(10/20 끝)은 빼고, 끝나는 날을 모르는 1+1 은 가격만
      expect(stores.get('2')).toMatchObject({ inspectDay: '2026-10-16', prices: [['20', 4980, 0]] });
      // 아직 안 끝난 할인은 그대로
      expect(stores.get('3')).toMatchObject({
        inspectDay: '2026-10-16',
        prices: [['10', 2400, 1, '2026-10-10', '2099-12-31']],
      });
      const brands = JSON.parse(await readFile(path.join(outDir, 'brands.json'), 'utf8'));
      expect(brands.stores).toMatchObject([{ brand: 'CU', inspectDay: '2026-10-16', prices: [['20', 1900, 0]] }]);
      // 화면에도 매장마다 조사한 날
      const res = await new KcaSource(outDir).compare({ lat: 37.4985, lng: 127.028 }, 500, '라면');
      expect(res!.groups[0].entries.map((e) => [e.store.id, e.inspectDay])).toEqual([
        ['kca:1', '2026-10-23'],
        ['kca:2', '2026-10-16'],
      ]);
      const deal = (await new KcaSource(outDir).deals({ lat: 35.17, lng: 129.07 }, 500))!.deals[0];
      expect(deal.description).toContain('참가격 2026-10-16 조사');
    });

    it('아직 안 올라왔으면 몇 번만 확인하고, 올라오면 전체를 다시 받는다', async () => {
      await run();
      calls.length = 0;
      const same = await run();
      expect(same.fetchedPrices).toBe(false);
      expect(calls.filter((c) => c === 'getProductPriceInfoSvc')).toHaveLength(2); // 빠진 판매점이 팔던 상품만
      // 나머지 판매점이 올라옴. 이마트 우유는 이번에는 안 나와도 전에 받은 값을 지킨다
      PRICES['20261023'] = { ...full, '10': full['10'].slice(1) };
      const r = await run();
      expect(r.fetchedPrices).toBe(true);
      expect(r.manifest.totals).toMatchObject({ stores: 4, located: 3, prices: 6 });
      expect(r.manifest.totals.carried).toBeUndefined();
      const stores = await allStores(r.manifest);
      expect(stores.get('1')!.prices[0].slice(0, 3)).toEqual(['10', 2200, 1]);
      expect(stores.get('2')!.inspectDay).toBeUndefined();
      // 다 올라온 뒤에는 더 확인하지 않는다
      calls.length = 0;
      await run();
      expect(calls).toEqual(['getStoreInfoSvc.do', 'getProductInfoSvc.do']);
    });

    it('거의 다 빠진 체인은 아직 안 끝난 지난 조사 행사를 다른 지점에도 붙인다', async () => {
      const ids = ['51', '52', '53', '54'];
      const add = (n: number) =>
        ids
          .slice(0, n)
          .map((id): [string, number, Record<string, string>] => [
            id,
            1580,
            { goodDcYn: 'Y', goodDcStartDay: '20261014', goodDcEndDay: '20991231' },
          ]);
      for (const [i, id] of ids.entries())
        stores.push({
          entpId: id,
          entpName: `GS더프레시 ${i + 1}호점`,
          entpTypeCode: 'SM',
          xMapCoord: String(127.1 + i / 100),
          yMapCoord: '37.55',
        });
      const chains = async () =>
        (JSON.parse(await readFile(path.join(outDir, 'brands.json'), 'utf8')).chains as { brand: string }[]).filter(
          (c) => c.brand === 'GS더프레시',
        );
      try {
        PRICES['20261016']['10'].push(...add(4));
        await run({ today: '2026-10-17', force: true });
        // 이번 조사에는 GS더프레시가 한 곳뿐 → 지난 조사에서 찾은 행사
        PRICES['20261023']['20'].push(['51', 4700]);
        await run();
        expect(await chains()).toMatchObject([{ price: 1580, updatedAt: '2026-10-16T00:00:00+09:00' }]);
        // 세 곳 이상 조사됐는데 행사가 없으면 끝난 것
        PRICES['20261023']['20'].push(['52', 4700], ['53', 4700]);
        await run({ force: true });
        expect(await chains()).toEqual([]);
      } finally {
        stores.splice(-ids.length);
      }
    });

    it('바로 전 조사에도 빠졌으면 그 전 조사 가격을 쓴다', async () => {
      await run();
      PRICES['20261030'] = PRICES['20261023'];
      try {
        const r = await run({ today: '2026-10-31' });
        expect(r.manifest).toMatchObject({ inspectDay: '2026-10-30', totals: { carried: 3 } });
        expect((await allStores(r.manifest)).get('2')!.inspectDay).toBe('2026-10-16');
        // 60일이 지난 조사는 더 쓰지 않는다
        PRICES['20261225'] = PRICES['20261023'];
        const later = await run({ today: '2026-12-26' });
        expect(later.manifest.totals.carried).toBeUndefined();
      } finally {
        delete PRICES['20261030'];
        delete PRICES['20261225'];
      }
    });
  });

  it('전국 보통 가격과 지난 조사들의 흐름을 만든다', async () => {
    // 매장 6곳이 파는 상품: 조사마다 값이 바뀜. 10/9 조사는 판매점이 적어서(일부만 올라옴) 흐름에서 빠진다
    const day = (base: number, n = 6): Record<string, [string, number][]> => ({
      '10': Array.from({ length: n }, (_, i): [string, number] => [String(i + 1), base + i * 100]),
    });
    const keep = { ...PRICES };
    Object.assign(PRICES, {
      '20261023': day(2000),
      '20261016': day(2100),
      '20261009': day(1000, 2),
      '20260925': day(2400),
    });
    try {
      const history = async () =>
        JSON.parse(await readFile(path.join(outDir, 'history.json'), 'utf8')) as PriceHistoryFile;
      const r = await run({ historyBackfill: 1 });
      const products = JSON.parse(await readFile(path.join(outDir, 'products.json'), 'utf8'));
      expect(products['10']).toEqual(['흰우유 1L', '1000ml', 2250]);
      expect(products['20']).toEqual(['라면 5입']); // 파는 매장이 적으면 보통 가격을 매기지 않는다
      expect((await history()).days).toEqual(['2026-10-16', '2026-10-23']);
      // 한 번에 하나씩 더 받고, 자료가 없는 날은 다시 묻지 않는다
      await run({ historyBackfill: 1 });
      await run({ historyBackfill: 1 });
      expect(await history()).toEqual({
        days: ['2026-09-25', '2026-10-16', '2026-10-23'],
        prices: { '10': [2650, 2350, 2250] },
      });
      expect(await new KcaSource(outDir).history('10')).toHaveLength(3);
      expect(r.manifest.versions['history.json']).toBeTruthy();
      // 매장 가격에도 보통 가격이 붙는다
      const res = await new KcaSource(outDir).compare({ lat: 37.4985, lng: 127.028 }, 500, '우유');
      expect(res!.groups[0].typicalPrice).toBe(2250);
    } finally {
      for (const k of Object.keys(PRICES)) delete PRICES[k];
      Object.assign(PRICES, keep);
    }
  });

  it('일부가 빠진 조사에서도 보통 가격은 지난 조사의 할인가까지 넣어 흐름과 같은 기준으로 계산한다', async () => {
    const keep = { ...PRICES };
    const sale = { goodDcYn: 'Y', goodDcStartDay: '20261010', goodDcEndDay: '20261020' };
    Object.assign(PRICES, {
      // 10/16: 6곳 중 4곳이 1,000원 할인 (10/20 끝), 2곳은 2,000원
      '20261016': {
        '10': Array.from({ length: 6 }, (_, i) => (i < 4 ? [String(i + 1), 1000, sale] : [String(i + 1), 2000])),
      },
      // 10/23: 한 곳만 올라옴
      '20261023': { '10': [['6', 2000]] },
    });
    try {
      await run({ today: '2026-10-17' });
      await run();
      const products = JSON.parse(await readFile(path.join(outDir, 'products.json'), 'utf8'));
      const history = JSON.parse(await readFile(path.join(outDir, 'history.json'), 'utf8')) as PriceHistoryFile;
      expect(products['10'][2]).toBe(1000);
      expect(history).toEqual({ days: ['2026-10-16', '2026-10-23'], prices: { '10': [1000, 1000] } });
    } finally {
      for (const k of Object.keys(PRICES)) delete PRICES[k];
      Object.assign(PRICES, keep);
    }
  });

  it('새 조사일 자료가 아직 없으면 지난 조사일로 만든다', async () => {
    const r = await run({ today: '2026-10-31' }); // 10/30 자료 없음 → 10/23
    expect(r.manifest.inspectDay).toBe('2026-10-23');
  });

  it('인증키 오류면 기존 자료를 그대로 두고 실패한다', async () => {
    await run();
    const before = await readFile(path.join(outDir, 'manifest.json'), 'utf8');
    failKey = true;
    await expect(run({ force: true })).rejects.toThrow(KcaApiError);
    await expect(run({ force: true })).rejects.toThrow(/인증키/);
    expect(await readFile(path.join(outDir, 'manifest.json'), 'utf8')).toBe(before);
    // 인증 오류는 다시 시도하지 않는다
    expect(calls.filter((c) => c === 'getStoreInfoSvc.do').length).toBeLessThanOrEqual(3);
  });

  it('검색은 만들어 둔 파일만 읽는다 (API 호출 없음)', async () => {
    await run();
    calls.length = 0;
    const kca = new KcaSource(outDir);
    const r = (await kca.deals({ lat: 37.4979, lng: 127.0276 }, 500))!;
    expect(calls).toEqual([]);
    expect(r.manifest.inspectDay).toBe('2026-10-23');
    const byId = Object.fromEntries(r.deals.map((d) => [d.id, d]));
    expect(Object.keys(byId).sort()).toEqual(['kca:1:10', 'kca:2:10']);
    expect(byId['kca:1:10']).toMatchObject({
      type: 'discount',
      salePrice: 2200,
      originalPrice: 2800,
      unit: '1000ml',
      startDate: '2026-10-20',
      category: 'mart',
    });
    // 주변(500m) 두 곳 평균 — 부산 매장은 들어가지 않는다
    expect(byId['kca:1:10'].priceCompare).toEqual({ avg: 2550, min: 2200, max: 2900, storeCount: 2 });
    expect(byId['kca:2:10']).toMatchObject({ type: 'one_plus_one', title: '흰우유 1L 1+1' });

    const cmp = (await kca.compare({ lat: 37.4979, lng: 127.0276 }, 500, '우유'))!;
    expect(cmp.groups[0]).toMatchObject({ productName: '흰우유 1L', min: 2200, max: 2900 });
    expect(cmp.groups[0].entries.map((e) => e.price)).toEqual([2200, 2900]);
  });

  it('스냅샷이 없으면 비어 있다', async () => {
    const kca = new KcaSource(path.join(dir, 'none'));
    expect(await kca.manifest()).toBeNull();
    expect(await kca.deals({ lat: 37.5, lng: 127 }, 500)).toBeNull();
  });

  it('인증키는 Encoding/Decoding 어느 쪽이든', () => {
    expect(normalizeServiceKey('abc%2Bdef%3D%3D')).toBe('abc+def==');
    expect(normalizeServiceKey(' abc+def== ')).toBe('abc+def==');
  });
});
