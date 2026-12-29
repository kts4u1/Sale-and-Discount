import { useEffect, useState } from 'react';
import type { BasketResponse, LatLng } from '@sale-radar/shared';
import { api } from '../api.ts';
import { formatDistance, formatPrice, formatRadius, shortDay } from '../lib/format.ts';

export interface BasketEntry {
  id: string;
  name: string;
  unit?: string;
}

interface Props {
  center: LatLng;
  radius: number;
  entries: BasketEntry[];
  onRemove: (id: string) => void;
  onClear: () => void;
}

/** 장바구니 최저가: 담은 생필품을 한 곳에서 다 살 때 어디가 가장 싼지 */
export function Basket({ center, radius, entries, onRemove, onClear }: Props) {
  const [data, setData] = useState<BasketResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const ids = entries.map((e) => e.id).join(',');

  useEffect(() => {
    if (!ids) {
      setData(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(undefined);
    const t = window.setTimeout(() => {
      api
        .basket(center.lat, center.lng, radius, ids.split(','))
        .then((r) => alive && setData(r))
        .catch((err) => alive && setError((err as Error).message))
        .finally(() => alive && setLoading(false));
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [ids, center.lat, center.lng, radius]);

  if (entries.length === 0) return null;
  const n = entries.length;
  const name = (id: string) => entries.find((e) => e.id === id)?.name ?? id;
  const stores = data?.stores ?? [];
  const best = stores[0];
  const complete = stores.filter((s) => s.found === best?.found);
  const priciest = complete.length > 1 ? complete[complete.length - 1] : undefined;
  const priced = data?.items.filter((i) => i.min !== undefined) ?? [];
  const splitTotal = priced.reduce((sum, i) => sum + (i.min ?? 0), 0);
  const splitStores = new Set(priced.map((i) => i.minStoreId)).size;

  return (
    <section className="basket">
      <header className="basket-head">
        <h3>🧺 장바구니 {n}개</h3>
        <button type="button" className="link-btn" onClick={onClear}>
          비우기
        </button>
      </header>
      <div className="chip-row wrap">
        {entries.map((e) => (
          <button key={e.id} type="button" className="chip small chip-on" onClick={() => onRemove(e.id)}>
            {e.name} ✕
          </button>
        ))}
      </div>
      {loading && <p className="muted small">주변 매장 합계를 계산하는 중…</p>}
      {error && <p className="notice error">{error}</p>}
      {data && !loading && stores.length === 0 && (
        <p className="muted small">반경 {formatRadius(radius)} 안의 조사 매장에서 담은 상품을 찾지 못했어요.</p>
      )}
      {best && !loading && (
        <>
          <p className="basket-best">
            한 곳에서 사면 <strong>{best.store.name}</strong>이 가장 싸요 · <strong>{formatPrice(best.total)}</strong>
            {best.found < n && (
              <span className="muted small">
                {' '}
                ({n}개 중 {best.found}개 판매)
              </span>
            )}
            {priciest && priciest.total > best.total && (
              <span className="good"> · 가장 비싼 곳보다 {formatPrice(priciest.total - best.total)} 절약</span>
            )}
          </p>
          {splitStores > 1 && splitTotal < best.total && (
            <p className="muted small">
              상품마다 가장 싼 곳({splitStores}곳)에서 따로 사면 {formatPrice(splitTotal)}
            </p>
          )}
          <ol className="compare-list basket-list">
            {stores.slice(0, 8).map((s, i) => (
              <li key={s.store.id} className={i === 0 ? 'lowest' : ''}>
                <span className="rank">{i + 1}</span>
                <span className="name">
                  {s.store.name}
                  <span className="muted small">
                    {' '}
                    {formatDistance(s.store.distance)}
                    {s.inspectDay && <span className="survey-day"> · {shortDay(s.inspectDay)} 조사</span>}
                  </span>
                  <span className="muted tiny basket-detail">
                    {Object.entries(s.prices)
                      .map(([id, p]) => `${name(id)} ${formatPrice(p)}${s.deals.includes(id) ? '(행사)' : ''}`)
                      .join(' · ')}
                    {s.found < n &&
                      ` · 없음: ${entries
                        .filter((e) => s.prices[e.id] === undefined)
                        .map((e) => e.name)
                        .join(', ')}`}
                  </span>
                </span>
                <span className="tags">
                  <span className={`badge ${s.found === n ? 'good-badge' : ''}`}>
                    {s.found}/{n}
                  </span>
                </span>
                <strong className="price">{formatPrice(s.total)}</strong>
              </li>
            ))}
          </ol>
          {data?.inspectDay && <p className="muted tiny">한국소비자원 참가격 {data.inspectDay} 조사 가격 기준</p>}
        </>
      )}
    </section>
  );
}
