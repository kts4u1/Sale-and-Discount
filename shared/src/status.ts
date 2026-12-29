import { SOURCE_LABELS } from './constants.ts';
import { currentCvs, type CvsSummary } from './cvs.ts';
import { kstNow } from './deal-utils.ts';
import type { KcaManifest } from './kca.ts';
import type { SourceId, SourceStatus } from './types.ts';

const REQUIRES: Partial<Record<SourceId, string>> = {
  kca: 'DATA_GO_KR_KEY',
  kakao: 'KAKAO_REST_API_KEY',
  naver: 'NAVER_CLIENT_ID, NAVER_CLIENT_SECRET',
};

export function sourceStatus(id: SourceId, enabled: boolean, extra: Partial<SourceStatus> = {}): SourceStatus {
  return { id, label: SOURCE_LABELS[id], enabled, ok: enabled, count: 0, requires: REQUIRES[id], ...extra };
}

/** 이 날수 이상 갱신되지 않으면 경고 */
export const STALE_DAYS = 3;

/** 참가격 스냅샷(하루 한 번 받아 둔 자료) 상태 */
export function kcaStatus(manifest: KcaManifest | null, count = 0, now = Date.now()): SourceStatus {
  if (!manifest) {
    return sourceStatus('kca', false, {
      message: '아직 받아 둔 참가격 자료가 없습니다. 인증키(DATA_GO_KR_KEY)를 넣고 데이터 업데이트를 한 번 실행하세요.',
    });
  }
  const ageDays = Math.floor((now - Date.parse(manifest.updatedAt)) / 86_400_000);
  return sourceStatus('kca', true, {
    count,
    updatedAt: manifest.updatedAt,
    baseDate: manifest.inspectDay,
    message:
      `${manifest.inspectDay} 조사 기준 · 하루 한 번 자동 갱신` +
      (manifest.totals?.carried ? ` · 이번 조사에 아직 없는 ${manifest.totals.carried}곳은 지난 조사 가격` : '') +
      (ageDays >= STALE_DAYS ? ` · ⚠️ ${ageDays}일 동안 갱신되지 않았어요` : ''),
  });
}

/** 착한가격업소 자료 상태 (extra: 직접 넣은 CSV 업소 수) */
export function goodPriceStatus(manifest: KcaManifest | null, extra = 0, count = 0): SourceStatus {
  const info = manifest?.goodPrice;
  const total = (info?.count ?? 0) + extra;
  if (total === 0) {
    return sourceStatus('goodprice', false, {
      message: '착한가격업소 자료를 아직 받지 못했어요 (업데이트 작업이 자동으로 받아요)',
    });
  }
  return sourceStatus('goodprice', true, {
    count,
    ...(info ? { updatedAt: info.updatedAt, ...(info.baseDate ? { baseDate: info.baseDate } : {}) } : {}),
    message: `전국 ${total.toLocaleString()}곳${info?.baseDate ? ` · 메뉴 가격 ${info.baseDate} 기준` : ''}`,
  });
}

/** 편의점 이달의 행사 목록 상태 */
export function cvsSourceStatus(summaries: CvsSummary[] | undefined, count = 0, today = kstNow().date): SourceStatus {
  const list = currentCvs(summaries ?? [], today);
  if (list.length === 0) {
    return sourceStatus('cvs', false, {
      message: '이번 달 편의점 행사 목록을 아직 받지 못했어요 (하루 한 번 자동으로 받아요)',
    });
  }
  return sourceStatus('cvs', true, {
    count,
    updatedAt: list.map((c) => c.fetchedAt).sort()[0],
    baseDate: list[0].month,
    message: `${list.map((c) => `${c.brand} ${c.count.toLocaleString()}개`).join(' · ')} · 검색하거나 주변 지점 카드를 누르면 보여요`,
  });
}
