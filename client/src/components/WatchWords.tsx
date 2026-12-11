import { useState, type FormEvent } from 'react';
import { normalizeText, type DealView } from '@sale-radar/shared';

const MAX_WORDS = 12;
const SUGGESTIONS = ['우유', '계란', '라면', '생수', '맥주', '커피', '치킨', '휴지'];

/** 행사가 관심 키워드 중 하나라도 포함하는지 */
export function watchMatcher(words: string[]): (d: Pick<DealView, 'title' | 'productName'>) => string | undefined {
  const norm = words.map((w) => [w, normalizeText(w)] as const).filter(([, n]) => n);
  return (d) => {
    const hay = normalizeText(`${d.title} ${d.productName ?? ''}`);
    return norm.find(([, n]) => hay.includes(n))?.[0];
  };
}

interface Props {
  words: string[];
  onChange: (words: string[]) => void;
}

/** 관심 상품 키워드: 맞는 행사가 생기면 목록 맨 위에 알려준다 */
export function WatchWords({ words, onChange }: Props) {
  const [text, setText] = useState('');
  const add = (w: string) => {
    const v = w.trim().slice(0, 20);
    if (!v || words.includes(v)) return;
    onChange([...words, v].slice(-MAX_WORDS));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add(text);
    setText('');
  };
  return (
    <section className="watch-box">
      <h3>⭐ 관심 상품 키워드</h3>
      <p className="muted small">
        자주 사는 상품을 적어 두면, 주변에 그 상품 행사가 있을 때 목록 맨 위에 알려 드려요. (이 기기에만 저장)
      </p>
      <form className="search-form" onSubmit={submit}>
        <label htmlFor="watch-word" className="sr-only">
          관심 키워드
        </label>
        <input
          id="watch-word"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="예: 우유, 신라면, 삼겹살"
          maxLength={20}
        />
        <button type="submit" className="btn primary" disabled={!text.trim()}>
          추가
        </button>
      </form>
      <div className="chip-row wrap">
        {words.map((w) => (
          <button
            key={w}
            type="button"
            className="chip small chip-on"
            onClick={() => onChange(words.filter((x) => x !== w))}
            aria-label={`${w} 지우기`}
          >
            {w} ✕
          </button>
        ))}
        {words.length === 0 &&
          SUGGESTIONS.map((w) => (
            <button key={w} type="button" className="chip small" onClick={() => add(w)}>
              + {w}
            </button>
          ))}
      </div>
    </section>
  );
}
