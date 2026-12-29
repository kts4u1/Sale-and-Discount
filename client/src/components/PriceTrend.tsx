import { useEffect, useState, type PointerEvent } from 'react';
import {
  TYPICAL_NOTICE_PCT,
  cheaperThanTypical,
  pricePerItem,
  type DealView,
  type PriceHistoryPoint,
} from '@sale-radar/shared';
import { api } from '../api.ts';
import { formatPrice, shortDay } from '../lib/format.ts';

/** "전국 보통 가격보다 12% 저렴" — 할인이라고 적혀 있어도 비싼 편이면 그대로 알려준다 */
export function TypicalPrice({ deal }: { deal: DealView }) {
  const pct = cheaperThanTypical(deal);
  if (pct === undefined || !deal.typicalPrice || deal.salePrice === undefined) return null;
  const each = pricePerItem(deal.salePrice, deal.type);
  return (
    <p className="typical">
      전국 보통 가격 <strong>{formatPrice(deal.typicalPrice)}</strong>
      {each !== deal.salePrice && ` · 여기는 개당 ${formatPrice(each)}`}
      {pct >= TYPICAL_NOTICE_PCT ? (
        <strong className="good"> · 👍 {pct}% 저렴</strong>
      ) : pct <= -TYPICAL_NOTICE_PCT ? (
        <strong className="pricey"> · ⚠️ {-pct}% 비쌈</strong>
      ) : (
        <span> · 비슷해요</span>
      )}
    </p>
  );
}

const W = 300;
const H = 56;
const PAD = 8;

/** 전국 보통 가격이 조사마다 어떻게 바뀌었는지 (조사가 3번 이상 쌓였을 때만) */
export function PriceTrend({ productId, compact }: { productId: string; compact?: boolean }) {
  const [points, setPoints] = useState<PriceHistoryPoint[]>([]);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setPoints([]);
    setActive(null);
    api
      .history(productId)
      .then((p) => alive && setPoints(p))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [productId]);

  if (points.length < 3) return null;
  const prices = points.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const first = points[0];
  const last = points[points.length - 1];
  const t0 = Date.parse(first.day);
  const span = Date.parse(last.day) - t0;
  // 변화가 거의 없는 상품이 크게 출렁이는 것처럼 보이지 않게, 세로 폭은 적어도 가격의 10%
  const range = Math.max(max - min, last.price * 0.1);
  const mid = (max + min) / 2;
  const x = (p: PriceHistoryPoint) => PAD + ((Date.parse(p.day) - t0) / span) * (W - PAD * 2);
  const y = (p: PriceHistoryPoint) => H / 2 - ((p.price - mid) / range) * (H - PAD * 2);
  const change = Math.round((last.price / first.price - 1) * 100);
  const shown = active === null ? last : points[active];

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p) - at) < Math.abs(x(points[best]) - at)) best = i;
    });
    setActive(best);
  };

  return (
    <figure className={`trend ${compact ? 'compact' : ''}`}>
      <figcaption>
        <span>전국 보통 가격 흐름</span>
        <span className="muted" aria-live="polite">
          {active !== null
            ? `${shortDay(shown.day)} 조사 ${formatPrice(shown.price)}`
            : change === 0
              ? '그대로예요'
              : `${shortDay(first.day)}보다 ${change < 0 ? '▼' : '▲'}${Math.abs(change)}%`}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${shortDay(first.day)} ${formatPrice(first.price)}에서 ${shortDay(last.day)} ${formatPrice(last.price)}. 최저 ${formatPrice(min)}, 최고 ${formatPrice(max)}`}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setActive(null)}
      >
        {active !== null && <line className="trend-cross" x1={x(shown)} x2={x(shown)} y1={0} y2={H} />}
        <polyline className="trend-line" points={points.map((p) => `${x(p)},${y(p)}`).join(' ')} />
        {/* 길이 0 인 둥근 선 = 가로로 늘려도 찌그러지지 않는 점 */}
        <line className="trend-ring" x1={x(shown)} x2={x(shown)} y1={y(shown)} y2={y(shown)} />
        <line className="trend-dot" x1={x(shown)} x2={x(shown)} y1={y(shown)} y2={y(shown)} />
      </svg>
      <div className="trend-ends muted">
        <span>
          {shortDay(first.day)} {formatPrice(first.price)}
        </span>
        <span>
          {shortDay(last.day)} {formatPrice(last.price)}
        </span>
      </div>
    </figure>
  );
}
