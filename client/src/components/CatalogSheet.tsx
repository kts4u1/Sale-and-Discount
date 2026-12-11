import { useEffect, useMemo, useState } from 'react';
import {
  CVS_KIND_ORDER,
  CVS_KINDS,
  cvsImage,
  normalizeText,
  type CatalogNearby,
  type CvsCatalog,
  type CvsKind,
} from '@sale-radar/shared';
import { api } from '../api.ts';
import { formatDistance, formatPrice } from '../lib/format.ts';
import { Sheet } from './Sheet.tsx';

interface Props {
  nearby: CatalogNearby | null;
  onClose: () => void;
}

const PAGE = 60;
type SortKey = 'default' | 'price' | 'unit';

/** 1+1 · 2+1 · 3+1 은 하나에 얼마인지 */
export function perUnit(kind: CvsKind, price: number): number | undefined {
  if (!price) return undefined;
  if (kind === '1+1') return Math.round(price / 2);
  if (kind === '2+1') return Math.round((price * 2) / 3);
  if (kind === '3+1') return Math.round((price * 3) / 4);
  return undefined;
}

/** 상품 사진 (없거나 못 불러오면 가게 아이콘) */
function CatalogImage({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span aria-hidden="true">🏪</span>;
  return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

/** 편의점 한 체인의 이달 행사 상품 전체 (사진·검색·종류별 보기) */
export function CatalogSheet({ nearby, onClose }: Props) {
  const [catalog, setCatalog] = useState<CvsCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<CvsKind | 'all'>('all');
  const [sort, setSort] = useState<SortKey>('default');
  const [visible, setVisible] = useState(PAGE);
  const brand = nearby?.brand;

  useEffect(() => {
    if (!brand) return;
    let alive = true;
    setLoading(true);
    setError(undefined);
    setQ('');
    setKind('all');
    setVisible(PAGE);
    api
      .catalog(brand)
      .then((c) => alive && setCatalog(c))
      .catch((err) => alive && setError((err as Error).message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [brand]);

  const counts = useMemo(() => {
    const c: Partial<Record<CvsKind, number>> = {};
    for (const i of catalog?.items ?? []) c[i[1]] = (c[i[1]] ?? 0) + 1;
    return c;
  }, [catalog]);

  const items = useMemo(() => {
    const words = q.split(/\s+/).map(normalizeText).filter(Boolean);
    const list = (catalog?.items ?? []).filter((i) => {
      if (kind !== 'all' && i[1] !== kind) return false;
      const n = normalizeText(i[0]);
      return words.every((w) => n.includes(w));
    });
    if (sort === 'price') return [...list].sort((a, b) => a[2] - b[2]);
    if (sort === 'unit') {
      const u = (i: (typeof list)[number]) => perUnit(i[1], i[2]) ?? i[2];
      return [...list].sort((a, b) => u(a) - u(b));
    }
    return list;
  }, [catalog, q, kind, sort]);

  useEffect(() => setVisible(PAGE), [q, kind, sort]);

  const title = nearby ? `${nearby.brand} 이달의 행사` : '편의점 행사';
  return (
    <Sheet open={Boolean(nearby)} title={title} onClose={onClose} wide>
      {nearby && (
        <div className="catalog">
          <p className="muted small">
            가까운 지점: <strong>{nearby.storeName}</strong> · {formatDistance(nearby.distance)}
            {nearby.storeCount > 1 && ` (반경 안 ${nearby.storeCount}곳)`} ·{' '}
            {nearby.startDate.slice(5).replace('-', '/')}~{nearby.endDate.slice(5).replace('-', '/')}
          </p>
          <p className="muted tiny">
            {nearby.brand} 본사 홈페이지의 전국 공통 행사예요. 지점마다 재고가 없거나 참여하지 않을 수 있어요.
            {catalog?.sourceUrl && (
              <>
                {' '}
                <a href={catalog.sourceUrl} target="_blank" rel="noreferrer">
                  원본 보기
                </a>
              </>
            )}
          </p>

          <div className="search-box">
            <span aria-hidden="true">🔍</span>
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="상품 이름 (예: 콜라, 라면, 맥주)"
              aria-label="행사 상품 검색"
            />
          </div>
          <div className="chip-row scroll" role="group" aria-label="행사 종류">
            <button
              type="button"
              className={`chip small ${kind === 'all' ? 'chip-on' : ''}`}
              aria-pressed={kind === 'all'}
              onClick={() => setKind('all')}
            >
              전체 {catalog?.items.length ?? nearby.count}
            </button>
            {CVS_KIND_ORDER.filter((k) => (counts[k] ?? nearby.byKind[k] ?? 0) > 0).map((k) => (
              <button
                key={k}
                type="button"
                className={`chip small ${kind === k ? 'chip-on' : ''}`}
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
              >
                {CVS_KINDS[k].label} {counts[k] ?? nearby.byKind[k]}
              </button>
            ))}
          </div>
          <div className="catalog-toolbar">
            <span className="muted small">{items.length.toLocaleString()}개</span>
            <label className="muted small">
              정렬{' '}
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                <option value="default">기본</option>
                <option value="price">낮은 가격순</option>
                <option value="unit">개당 가격순</option>
              </select>
            </label>
          </div>

          {loading && <p className="muted">불러오는 중…</p>}
          {error && <p className="notice error">{error}</p>}
          {!loading && catalog === null && !error && (
            <p className="muted">이번 달 행사 목록을 아직 받지 못했어요. 내일 다시 확인해 주세요.</p>
          )}

          <ul className="catalog-grid">
            {catalog &&
              items.slice(0, visible).map((item) => {
                const [name, k, price, original] = item;
                const img = cvsImage(catalog, item);
                const unit = perUnit(k, price);
                return (
                  <li key={`${name}|${k}`} className="catalog-item">
                    <div className="catalog-img">
                      <CatalogImage src={img} />
                      <span className={`badge type type-${CVS_KINDS[k].type}`}>{CVS_KINDS[k].label}</span>
                    </div>
                    <p className="catalog-name">{name}</p>
                    <p className="catalog-price">
                      {price > 0 && <strong>{formatPrice(price)}</strong>}
                      {original > price && <span className="original-price">{formatPrice(original)}</span>}
                    </p>
                    {unit !== undefined && <p className="per-item tiny">개당 {formatPrice(unit)}</p>}
                  </li>
                );
              })}
          </ul>
          {items.length > visible && (
            <button type="button" className="btn block" onClick={() => setVisible((v) => v + PAGE)}>
              더 보기 ({(items.length - visible).toLocaleString()}개 남음)
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}
