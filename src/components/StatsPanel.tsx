import React, { useMemo } from 'react';
import type { BarGroupSeries, StatsChartKind, StatsState } from '../types';
import { computeHistogram, parseCategories } from '../engine/statsPlot';
import { fmtSci, parseSeriesWithConstants } from '../engine/math';
import { pickNextSeriesIdentity, SERIES_PALETTE } from '../engine/presets';
import { LatexMath, SpringSwitch } from './Primitives';
import { ColorPickerPopover } from './ColorPickerPopover';
import { useI18n } from '../i18n';
import { IconAlert, IconPlus, IconTrash } from './Icons';

interface StatsPanelProps {
  state: StatsState;
  customPalette: string[];
  onChange: (patch: Partial<StatsState>) => void;
  onSaveCustomColor: (hex: string) => void;
  onRemoveCustomColor: (hex: string) => void;
}

export const StatsPanel: React.FC<StatsPanelProps> = ({
  state,
  customPalette,
  onChange,
  onSaveCustomColor,
  onRemoveCustomColor,
}) => {
  const { locale, t } = useI18n();
  const hist = useMemo(() => (state.kind === 'histogram' ? computeHistogram(state, locale) : null), [state, locale]);

  const updateBarSeries = (id: string, patch: Partial<BarGroupSeries>) => {
    onChange({
      barSeries: state.barSeries.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const addBarSeries = () => {
    const idInfo = pickNextSeriesIdentity(state.barSeries, t('groupPrefix'));
    onChange({
      barSeries: [
        ...state.barSeries,
        {
          id: `bar_${Date.now().toString(36)}_${state.barSeries.length}`,
          name: idInfo.name,
          color: idInfo.color,
          valuesText: '10, 20, 30, 25, 18',
          errText: '',
        },
      ],
    });
  };

  const removeBarSeries = (id: string) => {
    onChange({ barSeries: state.barSeries.filter((s) => s.id !== id) });
  };

  const pieSlices = useMemo(() => {
    if (state.kind !== 'pie') return [];
    const vals = parseSeriesWithConstants(state.pieValuesText).values;
    const cats = parseCategories(state.categoriesText);
    const len = Math.max(vals.length, cats.length);
    return Array.from({ length: len }, (_, i) => ({
      idx: i,
      label: cats[i] ?? t('sliceFallback', { n: i + 1 }),
      color: state.pieColors?.[i] ?? SERIES_PALETTE[i % SERIES_PALETTE.length],
    }));
  }, [state.kind, state.pieValuesText, state.categoriesText, state.pieColors]);

  const updatePieSliceColor = (idx: number, hex: string) => {
    const next = Array.from({ length: Math.max(pieSlices.length, idx + 1) }, (_, i) =>
      i === idx ? hex : state.pieColors?.[i] ?? SERIES_PALETTE[i % SERIES_PALETTE.length]
    );
    onChange({ pieColors: next });
  };

  return (
    <>
      <section className="panel-card">
        <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
          {(
            [
              { id: 'bar', label: t('statsBar') },
              { id: 'histogram', label: t('statsHist') },
              { id: 'pie', label: t('statsPie') },
            ] as Array<{ id: StatsChartKind; label: string }>
          ).map((k) => (
            <button
              key={k.id}
              type="button"
              className={`segmented-btn ${state.kind === k.id ? 'active' : ''}`}
              onClick={() => onChange({ kind: k.id })}
            >
              {k.label}
            </button>
          ))}
        </div>

        {state.kind !== 'pie' && (
          <div className="axis-row" style={{ marginTop: 9 }}>
            <div className="field-group">
              <span className="field-label">{t('axisX')}</span>
              <input value={state.xLabel} onChange={(e) => onChange({ xLabel: e.target.value })} />
            </div>
            <div className="field-group">
              <span className="field-label">{t('axisY')}</span>
              <input value={state.yLabel} onChange={(e) => onChange({ yLabel: e.target.value })} />
            </div>
          </div>
        )}
      </section>

      {state.kind === 'bar' && (
        <>
          <section className="panel-card">
            <div className="field-group">
              <span className="field-label">{t('categoriesLabel')}</span>
              <input
                value={state.categoriesText}
                onChange={(e) => onChange({ categoriesText: e.target.value })}
                placeholder={t('categoriesPlaceholder')}
              />
            </div>
            <div style={{ marginTop: 8 }}>
              <SpringSwitch
                checked={state.barShowValues}
                onChange={(v) => onChange({ barShowValues: v })}
                label={t('barShowValues')}
              />
            </div>
          </section>

          {state.barSeries.map((series) => (
            <section key={series.id} className="panel-card">
              <div className="curve-head">
                <ColorPickerPopover
                  color={series.color}
                  customPalette={customPalette}
                  onChange={(c) => updateBarSeries(series.id, { color: c })}
                  onSaveCustomColor={onSaveCustomColor}
                  onRemoveCustomColor={onRemoveCustomColor}
                  title={t('customBarColor')}
                />
                <input
                  className="curve-name-input"
                  value={series.name}
                  onChange={(e) => updateBarSeries(series.id, { name: e.target.value })}
                />
                <button
                  type="button"
                  className="btn-icon danger"
                  onClick={() => removeBarSeries(series.id)}
                  title={t('deleteGroup')}
                >
                  <IconTrash size={14} />
                </button>
              </div>
              <div className="data-inputs">
                <div className="data-line-row">
                  <span className="axis-tag">{t('valuesTag')}</span>
                  <input
                    className="data-input tnum"
                    value={series.valuesText}
                    onChange={(e) => updateBarSeries(series.id, { valuesText: e.target.value })}
                    placeholder="386, 218, 108 ..."
                  />
                </div>
                <div className="data-line-row">
                  <span className="axis-tag">±ΔY</span>
                  <input
                    className="data-input tnum"
                    value={series.errText}
                    onChange={(e) => updateBarSeries(series.id, { errText: e.target.value })}
                    placeholder={t('errPlaceholderOpt')}
                  />
                </div>
              </div>
            </section>
          ))}

          <button type="button" className="btn-surface" style={{ justifyContent: 'center' }} onClick={addBarSeries}>
            <IconPlus size={14} />
            <span>{t('addBarGroup')}</span>
          </button>
        </>
      )}

      {state.kind === 'histogram' && (
        <section className="panel-card">
          <div className="field-group">
            <span className="field-label">
              <span>{t('histRawData')}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>{t('histBarColor')}</span>
                <ColorPickerPopover
                  color={state.histColor}
                  customPalette={customPalette}
                  onChange={(c) => onChange({ histColor: c })}
                  onSaveCustomColor={onSaveCustomColor}
                  onRemoveCustomColor={onRemoveCustomColor}
                  align="right"
                  title={t('histColorTitle')}
                />
              </span>
            </span>
            <textarea
              rows={5}
              className="mono"
              value={state.histDataText}
              onChange={(e) => onChange({ histDataText: e.target.value })}
              placeholder={t('histPlaceholder')}
              style={{ resize: 'vertical', lineHeight: 1.55 }}
            />
          </div>

          <div className="inline-grid-2" style={{ marginTop: 9, alignItems: 'center' }}>
            <div className="field-group">
              <span className="field-label">
                {state.histBins === 0 ? t('binsAuto') : t('binsCount', { n: state.histBins })}
              </span>
              <input
                type="range"
                min={0}
                max={24}
                step={1}
                value={state.histBins}
                onChange={(e) => onChange({ histBins: Number(e.target.value) })}
                style={{ padding: '6px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
            <SpringSwitch
              checked={state.histShowNormal}
              onChange={(v) => onChange({ histShowNormal: v })}
              label={t('showNormal')}
            />
          </div>

          {hist?.error ? (
            <div className="alert-strip error">
              <IconAlert size={14} />
              <span>{hist.error}</span>
            </div>
          ) : (
            hist && (
              <div className="formula-strip">
                <div className="formula-main tnum">
                  <LatexMath
                    tex={`\\bar{x} = ${fmtSci(hist.mean, 4)},\\;\\; s = ${fmtSci(hist.std, 4)}`}
                  />
                </div>
                <div className="formula-meta tnum">
                  <span className="r2-chip">
                    <LatexMath tex={`u_A = \\frac{s}{\\sqrt{N}} = ${fmtSci(hist.ua, 4)}`} />
                  </span>
                  <span>{t('sampleSize', { n: hist.values.length })}</span>
                </div>
              </div>
            )
          )}
        </section>
      )}

      {state.kind === 'pie' && (
        <section className="panel-card">
          <div className="data-inputs">
            <div className="field-group">
              <span className="field-label">{t('sliceNames')}</span>
              <input
                value={state.categoriesText}
                onChange={(e) => onChange({ categoriesText: e.target.value })}
                placeholder={t('categoriesPlaceholder')}
              />
            </div>
            <div className="field-group">
              <span className="field-label">{t('sliceValues')}</span>
              <input
                className="mono"
                value={state.pieValuesText}
                onChange={(e) => onChange({ pieValuesText: e.target.value })}
                placeholder="41.2, 25.8, 16.5, 11.0, 5.5"
              />
            </div>
          </div>

          {pieSlices.length > 0 && (
            <div className="field-group" style={{ marginTop: 9 }}>
              <span className="field-label">{t('sliceColors')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                {pieSlices.map((sl) => (
                  <div
                    key={sl.idx}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 7px',
                      borderRadius: 6,
                      background: 'var(--bg-surface)',
                      fontSize: 11.5,
                    }}
                  >
                    <ColorPickerPopover
                      color={sl.color}
                      customPalette={customPalette}
                      onChange={(hex) => updatePieSliceColor(sl.idx, hex)}
                      onSaveCustomColor={onSaveCustomColor}
                      onRemoveCustomColor={onRemoveCustomColor}
                      size={13}
                      title={t('editSliceColor', { name: sl.label })}
                    />
                    <span>{sl.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="inline-grid-2" style={{ marginTop: 10 }}>
            <SpringSwitch
              checked={state.pieDonut}
              onChange={(v) => onChange({ pieDonut: v })}
              label={t('donutMode')}
            />
            <SpringSwitch
              checked={state.pieShowPercent}
              onChange={(v) => onChange({ pieShowPercent: v })}
              label={t('showPercent')}
            />
          </div>
        </section>
      )}
    </>
  );
};
