import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { num } from '../format';
import type { PointOutput } from '../useSimulation';
import { explain } from './explain';

/** Figures shown with a decimal; the rest are whole. */
const ONE_DECIMAL = new Set(['boost', 'air', 'litres']);

/** What the engine is doing right now, in a few plain sentences. */
export const Now = memo(function Now({ out }: { out: PointOutput | null }) {
  const { t } = useTranslation();
  return (
    <div className="simple-now-text" aria-live="polite">
      {out && explain(out.config, out.result).map((s) => (
        <p key={s.id}>{t(`simple.now.${s.id}`, Object.fromEntries(Object.entries(s.values ?? {}).map(([k, v]) => [k, num(v, ONE_DECIMAL.has(k) ? 1 : 0)])))}</p>
      ))}
    </div>
  );
});
