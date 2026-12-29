import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assembleSearch,
  compactCatalog,
  cvsImage,
  cvsSummary,
  kcaBasket,
  kcaNearbyStores,
  kstNow,
  monthRange,
  type CvsCatalog,
  type KcaTileFile,
  type Store,
} from '@sale-radar/shared';
import { kindOf, loadCvsCatalogs, parseCu, parseEmart24, parseSeven, type CvsFetcher } from '../src/cvs-events.ts';

/** 이마트24 행사 페이지 모양 (2026-12 실제 페이지에서 줄임) */
const EMART24 = `
<script> var pageLength = "20"; var totalCount = "3"; </script>
<section class="itemList">
  <div class="itemWrap">
    <div class="itemTit"><span class="floatL" style="opacity: 0;">NEW</span><span class="onepl floatR">1 + 1</span></div>
    <div class="itemSpImg"><img onerror="this.src='/assets/assets/imgs/productPlaceHolder.png'" src="https://msave.emart24.co.kr/cmsbo/upload/nHq/plu_image/500x500/8801007009322.JPG" alt=""></div>
    <div class="itemTxtWrap"><div class="itemtitle"><p><a href="#none">CJ)국산콩두부찌개용380G</a></p></div>
    <span><a href="#none" class="price">5,900 원</a></span></div>
  </div>
  <div class="itemWrap">
    <div class="itemTit"><span class="sale floatR">세일</span></div>
    <div class="itemSpImg"><img src="https://msave.emart24.co.kr/cmsbo/upload/nHq/plu_image/500x500/8801119746436.JPG" alt=""></div>
    <div class="itemTxtWrap"><div class="itemtitle"><p><a href="#none">하이트)테라&amp;참이슬리얼소맥캔485ml*4입</a></p></div>
    <span><a href="#none" class="priceOff">12,400 원</a><a href="#none" class="price">12,000 원</a></span></div>
  </div>
  <div class="itemWrap">
    <div class="itemTit"><span class="gola floatR">골라담기</span></div>
    <div class="itemSpImg"><img src="/assets/assets/imgs/productPlaceHolder.png" alt=""></div>
    <div class="itemTxtWrap"><div class="itemtitle"><p><a href="#none">레드)와인750ml</a></p></div>
    <span><a href="#none" class="price">31,600 원</a></span></div>
  </div>
</section>`;

describe('편의점 행사 페이지 읽기', () => {
  it('이마트24', () => {
    const r = parseEmart24(EMART24);
    expect(r.total).toBe(3);
    expect(r.pageSize).toBe(20);
    expect(r.items).toEqual([
      [
        'CJ)국산콩두부찌개용380G',
        '1+1',
        5900,
        0,
        'https://msave.emart24.co.kr/cmsbo/upload/nHq/plu_image/500x500/8801007009322.JPG',
      ],
      [
        '하이트)테라&참이슬리얼소맥캔485ml*4입',
        'sale',
        12000,
        12400,
        'https://msave.emart24.co.kr/cmsbo/upload/nHq/plu_image/500x500/8801119746436.JPG',
      ],
      ['레드)와인750ml', 'pick', 31600, 0, ''],
    ]);
  });

  it('CU · 세븐일레븐 (목록 조각)', () => {
    const cu = `<ul><li class="prod_list"><div class="prod_wrap"><div class="prod_img"><img src="//cdn.example/product/880.jpg"></div>
      <div class="prod_text"><div class="name"><p>펩시콜라 500ml</p></div><div class="price"><strong>2,000</strong>원</div></div>
      <div class="badge"><span class="plus1">1+1</span></div></div></li></ul>`;
    expect(parseCu(cu)).toEqual([['펩시콜라 500ml', '1+1', 2000, 0, 'https://cdn.example/product/880.jpg']]);
    const seven = `<li><div class="pic_product"><img src="/upload/product/88/1.jpg"><div class="pic_product_btm">
      <div class="name">롯데)빼빼로</div><div class="price"><span>1,700</span></div></div></div></li>`;
    expect(parseSeven(seven, '2+1')).toEqual([
      ['롯데)빼빼로', '2+1', 1700, 0, 'https://www.7-eleven.co.kr/upload/product/88/1.jpg'],
    ]);
  });

  it('행사 표시', () => {
    expect(kindOf('1 + 1')).toBe('1+1');
    expect(kindOf('2+1')).toBe('2+1');
    expect(kindOf('덤증정')).toBe('gift');
    expect(kindOf('골라담기')).toBe('pick');
    expect(kindOf('SALE')).toBe('sale');
    expect(kindOf('신상품')).toBeUndefined();
  });
});

describe('편의점 행사 목록 보관', () => {
  let rawDir: string;
  beforeEach(async () => {
    rawDir = await mkdtemp(path.join(tmpdir(), 'cvs-'));
  });
  afterEach(async () => {
    await rm(rawDir, { recursive: true, force: true });
  });

  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => [`상품${i}`, '1+1', 1000, 0, ''] as [string, '1+1', number, number, string]);
  const fetcher = (fn: CvsFetcher['fetch']): CvsFetcher => ({ brand: '이마트24', sourceUrl: 'https://e', fetch: fn });

  it('받지 못하면 같은 달에 받아 둔 목록을 쓰고, 달이 바뀌면 버린다', async () => {
    const ok = await loadCvsCatalogs({ rawDir, today: '2026-12-03', fetchers: [fetcher(async () => items(15))] });
    expect(ok[0]).toMatchObject({ month: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31' });
    expect(ok[0].items).toHaveLength(15);

    const failing = fetcher(async () => {
      throw new Error('HTTP 503');
    });
    const logs: string[] = [];
    const kept = await loadCvsCatalogs({ rawDir, today: '2026-12-20', fetchers: [failing], log: (m) => logs.push(m) });
    expect(kept[0].items).toHaveLength(15);
    expect(logs[0]).toContain('이번 달에 받아 둔 목록을 씁니다');

    expect(await loadCvsCatalogs({ rawDir, today: '2027-01-02', fetchers: [failing] })).toEqual([]);
  });

  it('월초에 홈페이지가 아직 지난달 목록이면 이번 달 행사로 쓰지 않는다', async () => {
    const load = (today: string, list: () => ReturnType<typeof items>) =>
      loadCvsCatalogs({ rawDir, today, fetchers: [fetcher(async () => list())] });
    await load('2026-12-30', () => items(100));
    expect(await load('2027-01-01', () => items(100))).toEqual([]);
    // 새 목록으로 바뀌면 바로 쓴다
    const changed = items(100).map((i, n) => (n < 30 ? ([`새 ${i[0]}`, ...i.slice(1)] as typeof i) : i));
    expect((await load('2027-01-02', () => changed))[0]).toMatchObject({ month: '2027-01' });
    // 며칠이 지나도 같으면 정말 같은 행사로 본다
    expect((await load('2027-02-06', () => changed))[0]).toMatchObject({ month: '2027-02' });
  });

  it('너무 적게 찾으면(페이지 모양이 바뀜) 쓰지 않는다', async () => {
    const logs: string[] = [];
    const r = await loadCvsCatalogs({
      rawDir,
      today: '2026-12-03',
      fetchers: [fetcher(async () => items(3))],
      log: (m) => logs.push(m),
    });
    expect(r).toEqual([]);
    expect(logs[0]).toMatch(/::warning::.*3개밖에/);
  });
});

describe('편의점 행사 · 장바구니 계산', () => {
  const catalog: CvsCatalog = {
    brand: '이마트24',
    month: '2026-12',
    ...monthRange('2026-12'),
    fetchedAt: '2026-12-11T00:00:00Z',
    sourceUrl: 'https://e',
    items: [
      ['콜라', '1+1', 2000, 0, 'https://img.example/a/1.jpg'],
      ['사이다', '2+1', 1800, 0, 'https://img.example/a/2.jpg'],
      ['맥주', 'sale', 9000, 10000, 'https://other.example/3.jpg'],
    ],
  };

  it('사진 주소의 공통 앞부분을 한 번만 적는다', () => {
    const c = compactCatalog(catalog);
    expect(c.imageBase).toBe('https://img.example/a/');
    expect(c.items.map((i) => i[4])).toEqual(['1.jpg', '2.jpg', 'https://other.example/3.jpg']);
    expect(c.items.map((i) => cvsImage(c, i))).toEqual(catalog.items.map((i) => i[4]));
    expect(monthRange('2027-02').endDate).toBe('2027-02-28');
  });

  it('주변에 그 체인 지점이 있으면 "이달의 행사" 요약을 붙인다', () => {
    const store = (id: string, name: string, lat: number): Store => ({
      id,
      name,
      category: 'convenience',
      lat,
      lng: 127,
      sources: ['osm'],
    });
    const { response } = assembleSearch({
      query: { lat: 37.5, lng: 127, radius: 1000 },
      now: kstNow(new Date('2026-12-11T03:00:00Z')),
      includeSample: false,
      storeLists: [
        [store('a', '이마트24 역삼점', 37.503), store('b', '이마트24 강남점', 37.501), store('c', 'CU', 37.5)],
      ],
      deals: [],
      sources: [],
      cvs: [cvsSummary(catalog), { ...cvsSummary(catalog), brand: '세븐일레븐' }],
    });
    // 지난달 목록은 쓰지 않는다
    const nextMonth = assembleSearch({
      query: { lat: 37.5, lng: 127, radius: 1000 },
      now: kstNow(new Date('2027-01-02T03:00:00Z')),
      includeSample: false,
      storeLists: [[store('a', '이마트24 역삼점', 37.503)]],
      deals: [],
      sources: [],
      cvs: [cvsSummary(catalog)],
    });
    expect(nextMonth.response.catalogs).toEqual([]);
    expect(response.catalogs).toEqual([
      expect.objectContaining({
        brand: '이마트24',
        storeId: 'b',
        storeName: '이마트24 강남점',
        storeCount: 2,
        count: 3,
        byKind: { '1+1': 1, '2+1': 1, sale: 1 },
      }),
    ]);
  });

  it('장바구니: 다 파는 매장 중 합계가 싼 곳부터', () => {
    const tile: KcaTileFile = {
      tile: 'x',
      stores: [
        {
          id: '1',
          name: 'A마트',
          category: 'mart',
          lat: 37.5,
          lng: 127,
          prices: [
            ['10', 2000, 0],
            ['20', 3000, 1],
          ],
        },
        {
          id: '2',
          name: 'B마트',
          category: 'mart',
          lat: 37.501,
          lng: 127,
          prices: [
            ['10', 1800, 0],
            ['20', 3500, 0],
          ],
        },
        { id: '3', name: 'C편의점', category: 'convenience', lat: 37.5, lng: 127.001, prices: [['10', 1500, 0]] },
      ],
    };
    const nearby = kcaNearbyStores([tile], { lat: 37.5, lng: 127 }, 1000);
    const r = kcaBasket(nearby, { '10': ['우유', '1L'], '20': ['라면'] }, ['10', '20', '999']);
    expect(r.items).toEqual([
      { productId: '10', name: '우유', unit: '1L', storeCount: 3, min: 1500, minStoreId: 'kca:3' },
      { productId: '20', name: '라면', unit: undefined, storeCount: 2, min: 3000, minStoreId: 'kca:1' },
    ]);
    expect(r.stores.map((s) => [s.store.name, s.found, s.total, s.deals])).toEqual([
      ['A마트', 2, 5000, ['20']],
      ['B마트', 2, 5300, []],
      ['C편의점', 1, 1500, []],
    ]);
  });
});
