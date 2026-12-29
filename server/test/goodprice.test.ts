import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cheaperThanTypical, goodPriceDeals, median, recommendScore, type DealView } from '@sale-radar/shared';
import { crawlMap, joinGoodPrice, loadGoodPrice, publicPhone, roadKey, type Box } from '../src/goodprice-update.ts';
import { goodPriceCategory } from '../src/importers.ts';

/** 전국에 흩어진 가짜 업소 n 곳 (실제 지도 응답 모양) */
const mapItems = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    bsshSn: String(i + 1),
    bsshNm: i === 0 ? '엄마&amp;손 국밥' : `가게${i}`,
    indutyCd: '13',
    indutyNm: '김치찌개',
    roadNm: `서울특별시 강남구 역삼로 ${i + 1} ()`,
    bsshTelno: i === 0 ? '010-1234-5678' : '02-555-1234',
    lat: String(34 + (i % 40) * 0.1),
    lot: String(126 + Math.floor(i / 40) * 0.05),
    menuNm: '국밥',
    menuPc: '7000',
  }));

const answer = (all: ReturnType<typeof mapItems>, [s, w, n, e]: Box, limit = 500) => {
  const hit = all.filter((i) => +i.lat >= s && +i.lat <= n && +i.lot >= w && +i.lot <= e);
  return hit.length > limit
    ? { mode: 'cluster', clusters: [{ clusterCnt: hit.length }] }
    : { mode: 'point', items: hit };
};

describe('착한가격업소 받기', () => {
  it('많은 칸은 넷으로 나눠 빠짐없이 모은다', async () => {
    const all = mapItems(1200);
    let asked = 0;
    const stores = await crawlMap(async (box) => {
      asked++;
      return answer(all, box, 100);
    });
    expect(stores).toHaveLength(1200);
    expect(asked).toBeLessThan(200);
    expect(stores.find((s) => s.id === '1')).toMatchObject({
      name: '엄마&손 국밥',
      category: '한식',
      address: '서울특별시 강남구 역삼로 1',
      phone: undefined, // 휴대전화 번호는 싣지 않는다
      item: { name: '국밥', price: 7000 },
    });
    await expect(crawlMap(async () => ({}))).rejects.toThrow('알 수 없는 지도 응답');
  });

  it('도로명 주소에서 짝 맞출 부분만 뽑는다', () => {
    expect(roadKey('서울특별시 노원구 동일로 1353 (상계동) 지하 1층')).toBe('동일로1353');
    expect(roadKey('대전광역시 중구 중앙로 164번길 22-7 (은행동)')).toBe('중앙로164번길22-7');
    expect(roadKey('대전광역시 중구 중앙로164번길 22-7')).toBe('중앙로164번길22-7');
    expect(roadKey('주소 없음')).toBeUndefined();
    expect(publicPhone('031-123-4567')).toBe('031-123-4567');
    expect(publicPhone('010.1234.5678')).toBeUndefined();
  });

  it('메뉴 파일과 지도를 합치고, 잘못 적힌 가격은 버린다', () => {
    const { stores, matched } = joinGoodPrice(
      [
        {
          id: 'x',
          name: '착한 국밥',
          category: 'food',
          categoryDetail: '한식',
          address: '서울특별시 강남구 역삼로 1 (역삼동)',
          items: [
            { name: '정식', price: 6 },
            { name: '국밥', price: 7000 },
            { name: '수육', price: 12000 },
          ],
        },
      ],
      [
        { id: '1', name: '착한국밥', lat: 37.5, lng: 127, address: '서울특별시 강남구 역삼로 1', category: '한식' },
        { id: '2', name: '새 가게', lat: 37.5, lng: 127, category: '이용업', item: { name: '커트', price: 9000 } },
      ],
    );
    expect(matched).toBe(1);
    expect(stores[0]).toMatchObject({ id: 'gp1', items: [{ name: '국밥' }, { name: '수육' }] });
    expect(stores[1]).toMatchObject({ id: 'gp2', category: 'beauty', items: [{ name: '커트', price: 9000 }] });
  });

  it('업종 이름을 가게 이름보다 먼저 믿는다', () => {
    expect(goodPriceCategory('한식 우리마트식당')).toBe('food');
    expect(goodPriceCategory('기타비요식업 들꽃사진관')).toBe('etc');
    expect(goodPriceCategory('기타요식업 행복카페')).toBe('cafe');
    expect(goodPriceCategory('기타요식업 만나김밥')).toBe('food');
  });

  describe('저장', () => {
    let rawDir: string;
    let broken = false;
    let requests = 0;
    beforeEach(async () => {
      rawDir = await mkdtemp(path.join(tmpdir(), 'gp-'));
      broken = false;
      requests = 0;
      const all = mapItems(1100);
      const csv = `\ufeff시도,시군,업종,업소명,주소,메뉴1,가격1,메뉴2,가격2\n서울특별시,강남구,한식,가게1,서울특별시 강남구 역삼로 2 (역삼동),국밥,7000 ,수육,"12,000"`;
      vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
        requests++;
        const url = String(input);
        if (broken) throw new Error('Connection reset');
        if (url.includes('selectMapData')) {
          const p = new URLSearchParams(String(init?.body));
          const box = ['swLat', 'swLng', 'neLat', 'neLng'].map((k) => Number(p.get(k))) as Box;
          return Response.json(answer(all, box));
        }
        if (url.includes('/fileData.do'))
          return new Response(`<a onclick="fn_fileDataDown('3045247', 'uddi:abc', '')">`);
        if (url.includes('selectFileDataDownload'))
          return Response.json({
            atchFileId: 'FILE_1',
            fileDetailSn: '1',
            fileDataRegistVO: { orginlFileNm: '착한가격업소_현황_20260930.csv' },
          });
        if (url.includes('fileDownload.do?atchFileId=FILE_1')) return new Response(csv);
        return new Response('', { status: 404 });
      });
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      await rm(rawDir, { recursive: true, force: true });
    });

    it('2주 동안은 다시 받지 않고, 실패하면 지난 자료를 쓴다', async () => {
      const opts = { rawDir, delayMs: 0, retryDelayMs: 0 };
      const first = await loadGoodPrice(opts);
      expect(first).toMatchObject({ baseDate: '2026-09-30' });
      expect(first!.stores).toHaveLength(1100);
      expect(first!.stores.find((s) => s.name === '가게1')!.items).toHaveLength(2);
      const n = requests;
      await loadGoodPrice(opts);
      expect(requests).toBe(n);
      broken = true;
      const logs: string[] = [];
      const kept = await loadGoodPrice({ ...opts, maxAgeMs: 0, log: (m) => logs.push(m) });
      expect(kept!.stores).toHaveLength(1100);
      expect(logs.join()).toContain('지난번 자료를 씁니다');
      expect(JSON.parse(await readFile(path.join(rawDir, 'goodprice.json'), 'utf8')).stores).toHaveLength(1100);
    });
  });

  it('행사 카드의 가격은 제목과 같은 대표 메뉴 가격', () => {
    const { deals } = goodPriceDeals(
      {
        baseDate: '2026-09-30',
        stores: [
          {
            id: 'gp1',
            name: '국밥집',
            category: 'food',
            lat: 37.5,
            lng: 127,
            items: [
              { name: '국밥', price: 7000 },
              { name: '공깃밥', price: 1000 },
            ],
          },
        ],
      },
      { lat: 37.5, lng: 127 },
      100,
    );
    expect(deals[0]).toMatchObject({ title: '국밥 7,000원', salePrice: 7000 });
    expect(deals[0].description).toContain('2026-09-30 기준');
  });
});

describe('전국 보통 가격 비교', () => {
  it('중간값과 싼 정도', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(3); // 2.5 → 반올림
    expect(cheaperThanTypical({ type: 'discount', salePrice: 800, typicalPrice: 1000 })).toBe(20);
    expect(cheaperThanTypical({ type: 'discount', salePrice: 1200, typicalPrice: 1000 })).toBe(-20);
    // 1+1 은 한 개 값으로 비교
    expect(cheaperThanTypical({ type: 'one_plus_one', salePrice: 1200, typicalPrice: 1000 })).toBe(40);
    expect(cheaperThanTypical({ type: 'discount', salePrice: 1200 })).toBeUndefined();
  });

  it('할인이라도 전국 보통 가격보다 비싸면 추천 순위가 내려간다', () => {
    const deal = (salePrice: number) =>
      ({
        type: 'discount',
        salePrice,
        typicalPrice: 1000,
        effectiveDiscount: 10,
        distance: 0,
        confirms: 0,
        likes: 0,
      }) as DealView;
    expect(recommendScore(deal(800), 1000)).toBeGreaterThan(recommendScore(deal(1200), 1000));
  });
});
