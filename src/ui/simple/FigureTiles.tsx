import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { CycleResult } from '../../core/simulator';
import { num } from '../format';
import { figures, litresOfTen } from './figures';

const G = 9.81;

/** Force, power and how much of the fuel gets to the crankshaft, each with what it means. */
export const FigureTiles = memo(function FigureTiles({ r }: { r: CycleResult | undefined }) {
  const { t } = useTranslation();
  const f = r && figures(r);
  const pulls = !r || r.torque >= 0;
  const litres = r ? litresOfTen(r) : 0;
  return (
    <div className="simple-figures">
      <div className="simple-figure">
        <span className="tile-label">{t('simple.figures.force')}</span>
        <span className="tile-value">{f ? f.force : '—'}<small> N·m</small></span>
        <span className="tile-sub">{r && (pulls ? t('simple.figures.forceSub', { kg: num(r.torque / G, r.torque / G < 10 ? 1 : 0) }) : t('simple.figures.forceBrake'))}</span>
      </div>
      <div className="simple-figure">
        <span className="tile-label">{t('simple.figures.power')}</span>
        <span className="tile-value">{f ? f.power : '—'}<small> {t('units.hp')}</small></span>
        <span className="tile-sub">{r && (pulls ? t('simple.figures.powerSub', { kw: num(r.power / 1000, r.power < 1e5 ? 1 : 0) }) : t('simple.figures.powerBrake'))}</span>
      </div>
      <div className="simple-figure fuel">
        <span className="tile-label">{t('simple.figures.fuel')}</span>
        <span className="tile-value">{f ? t('simple.figures.fuelValue', { value: f.fuel }) : '—'}<small> L</small></span>
        <span className="simple-litres" aria-hidden>
          {Array.from({ length: 10 }, (_, i) => <i key={i} style={{ '--part': `${100 * Math.min(Math.max(litres - i, 0), 1)}%` } as React.CSSProperties} />)}
        </span>
        <span className="tile-sub">{t(r && litres === 0 ? 'simple.figures.fuelNone' : 'simple.figures.fuelSub')}</span>
      </div>
    </div>
  );
});
