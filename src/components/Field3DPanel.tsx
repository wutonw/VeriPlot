import React, { useMemo } from 'react';
import type { Field3DKind, Field3DState } from '../types';
import { COLORMAP_OPTIONS, type ColormapName } from '../engine/colormaps';
import { expressionToLatex } from '../engine/expr';
import { evaluateSurfaceGrid } from '../engine/field3dPlot';
import { fmtSci } from '../engine/math';
import { LatexMath, SpringSwitch } from './Primitives';
import { ColorPickerPopover } from './ColorPickerPopover';
import { getColormapLabel, useI18n } from '../i18n';
import { IconAlert, IconReset } from './Icons';

interface Field3DPanelProps {
  state: Field3DState;
  customPalette: string[];
  onChange: (patch: Partial<Field3DState>) => void;
  onSaveCustomColor: (hex: string) => void;
  onRemoveCustomColor: (hex: string) => void;
}

const VIEW_PRESETS: Array<{ id: string; label: string; az: number; el: number }> = [
  { id: 'iso', label: '等轴测', az: -38, el: 28 },
  { id: 'xy', label: '俯视 XY', az: 0, el: 89 },
  { id: 'xz', label: '正视 XZ', az: 0, el: 0 },
  { id: 'yz', label: '侧视 YZ', az: -90, el: 0 },
];

export const Field3DPanel: React.FC<Field3DPanelProps> = ({
  state,
  customPalette,
  onChange,
  onSaveCustomColor,
  onRemoveCustomColor,
}) => {
  const { locale, t } = useI18n();
  const evalCheck = useMemo(
    () => (state.kind !== 'scatter3' ? evaluateSurfaceGrid(state, false, false, locale) : null),
    [state, locale]
  );

  const latexPreview = useMemo(() => expressionToLatex(state.exprZ, 'z'), [state.exprZ]);
  const customStops: [string, string, string] = state.customColormap ?? ['#1d3557', '#2a9d8f', '#f4a261'];

  const updateStop = (idx: 0 | 1 | 2, hex: string) => {
    const next: [string, string, string] = [...customStops] as [string, string, string];
    next[idx] = hex;
    onChange({ colormap: 'custom', customColormap: next });
  };

  return (
    <>
      <section className="panel-card">
        <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
          {(
            [
              { id: 'surface', label: t('f3dSurface') },
              { id: 'scatter3', label: t('f3dScatter') },
              { id: 'heatmap', label: t('f3dHeatmap') },
            ] as Array<{ id: Field3DKind; label: string }>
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

        <div className="inline-grid-3" style={{ marginTop: 9 }}>
          <div className="field-group">
            <span className="field-label">{t('xShort')}</span>
            <input value={state.xLabel} onChange={(e) => onChange({ xLabel: e.target.value })} />
          </div>
          <div className="field-group">
            <span className="field-label">{t('yShort')}</span>
            <input value={state.yLabel} onChange={(e) => onChange({ yLabel: e.target.value })} />
          </div>
          <div className="field-group">
            <span className="field-label">{t('zShort')}</span>
            <input value={state.zLabel} onChange={(e) => onChange({ zLabel: e.target.value })} />
          </div>
        </div>
      </section>

      {state.kind !== 'scatter3' ? (
        <section className="panel-card">
          <div className="field-group">
            <span className="field-label">{t('exprZLabel')}</span>
            <input
              className="mono"
              value={state.exprZ}
              onChange={(e) => onChange({ exprZ: e.target.value })}
              placeholder={t('exprZPlaceholder')}
              spellCheck={false}
            />
          </div>

          {latexPreview && !evalCheck?.error && (
            <div className="formula-strip" style={{ marginTop: 7 }}>
              <div className="formula-main">
                <LatexMath tex={latexPreview} />
              </div>
              {evalCheck?.isInfinite && (
                <div className="formula-meta tnum">
                  <span>
                    {t('domainMeta', { x0: fmtSci(evalCheck.xMin, 3), x1: fmtSci(evalCheck.xMax, 3), n: evalCheck.effectiveN })}
                  </span>
                </div>
              )}
            </div>
          )}

          {evalCheck?.error && (
            <div className="alert-strip error">
              <IconAlert size={14} />
              <span>{evalCheck.error}</span>
            </div>
          )}

          <div className="inline-grid-2" style={{ marginTop: 9 }}>
            <div className="field-group">
              <span className="field-label">{t('xRangeAuto')}</span>
              <div className="inline-grid-2">
                <input
                  className="mono"
                  value={state.xMin}
                  onChange={(e) => onChange({ xMin: e.target.value })}
                  placeholder={t('autoShort')}
                />
                <input
                  className="mono"
                  value={state.xMax}
                  onChange={(e) => onChange({ xMax: e.target.value })}
                  placeholder={t('autoShort')}
                />
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">{t('yRangeAuto')}</span>
              <div className="inline-grid-2">
                <input
                  className="mono"
                  value={state.yMin}
                  onChange={(e) => onChange({ yMin: e.target.value })}
                  placeholder={t('autoShort')}
                />
                <input
                  className="mono"
                  value={state.yMax}
                  onChange={(e) => onChange({ yMax: e.target.value })}
                  placeholder={t('autoShort')}
                />
              </div>
            </div>
          </div>

          <div className="inline-grid-2" style={{ marginTop: 9 }}>
            <div className="field-group">
              <span className="field-label">{t('colormapLabel')}</span>
              <select
                value={state.colormap}
                onChange={(e) => onChange({ colormap: e.target.value as ColormapName })}
              >
                {COLORMAP_OPTIONS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {getColormapLabel(c.id, c.label, locale)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-group">
              <span className="field-label tnum">{t('gridDensity', { n: state.gridN })}</span>
              <input
                type="range"
                min={48}
                max={180}
                step={8}
                value={state.gridN}
                onChange={(e) => onChange({ gridN: Number(e.target.value) })}
                style={{ padding: '6px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
          </div>

          {state.colormap === 'custom' && (
            <div className="custom-cmap-bar">
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{t('customStops')}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {([t('stopLow'), t('stopMid'), t('stopHigh')] as const).map((lbl, idx) => (
                  <div key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ColorPickerPopover
                      color={customStops[idx]}
                      customPalette={customPalette}
                      onChange={(hex) => updateStop(idx as 0 | 1 | 2, hex)}
                      onSaveCustomColor={onSaveCustomColor}
                      onRemoveCustomColor={onRemoveCustomColor}
                      size={16}
                      title={lbl}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{lbl}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ marginTop: 9, display: 'flex', flexDirection: 'column', gap: 7 }}>
            <SpringSwitch
              checked={Boolean(state.fullBleed)}
              onChange={(v) => onChange({ fullBleed: v })}
              label={t('fullBleed')}
            />
            {state.kind === 'surface' ? (
              <>
                {!state.fullBleed && (
                  <SpringSwitch
                    checked={state.showFloorContours !== false}
                    onChange={(v) => onChange({ showFloorContours: v })}
                    label={t('floorContours')}
                  />
                )}
                <SpringSwitch
                  checked={Boolean(state.showSurfaceContours)}
                  onChange={(v) => onChange({ showSurfaceContours: v })}
                  label={t('surfaceContours')}
                />
                <SpringSwitch
                  checked={state.showWireframe}
                  onChange={(v) => onChange({ showWireframe: v })}
                  label={t('wireframe')}
                />
                {(state.showFloorContours !== false || state.showSurfaceContours) && (
                  <div className="field-group" style={{ marginTop: 2 }}>
                    <span className="field-label tnum">{t('contourLevels', { n: state.contourLevels })}</span>
                    <input
                      type="range"
                      min={4}
                      max={20}
                      step={1}
                      value={state.contourLevels}
                      onChange={(e) => onChange({ contourLevels: Number(e.target.value) })}
                      style={{ padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="inline-grid-2" style={{ alignItems: 'center' }}>
                <SpringSwitch
                  checked={state.showContours}
                  onChange={(v) => onChange({ showContours: v })}
                  label={t('showContours')}
                />
                <div className="field-group">
                  <span className="field-label tnum">{t('levelsShort', { n: state.contourLevels })}</span>
                  <input
                    type="range"
                    min={4}
                    max={20}
                    step={1}
                    value={state.contourLevels}
                    onChange={(e) => onChange({ contourLevels: Number(e.target.value) })}
                    style={{ padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
                  />
                </div>
              </div>
            )}
          </div>
        </section>
      ) : (
        <section className="panel-card">
          <div className="data-inputs">
            <div className="data-line-row">
              <span className="axis-tag">X</span>
              <input
                className="data-input tnum"
                value={state.scatterXText}
                onChange={(e) => onChange({ scatterXText: e.target.value })}
                placeholder={t('scatterXPh')}
              />
            </div>
            <div className="data-line-row">
              <span className="axis-tag">Y</span>
              <input
                className="data-input tnum"
                value={state.scatterYText}
                onChange={(e) => onChange({ scatterYText: e.target.value })}
                placeholder={t('scatterYPh')}
              />
            </div>
            <div className="data-line-row">
              <span className="axis-tag">Z</span>
              <input
                className="data-input tnum"
                value={state.scatterZText}
                onChange={(e) => onChange({ scatterZText: e.target.value })}
                placeholder={t('scatterZPh')}
              />
            </div>
          </div>

          <div className="inline-grid-2" style={{ marginTop: 9 }}>
            <SpringSwitch
              checked={state.scatterConnect}
              onChange={(v) => onChange({ scatterConnect: v })}
              label={t('scatterConnect')}
            />
            <SpringSwitch
              checked={state.scatterDropLines}
              onChange={(v) => onChange({ scatterDropLines: v })}
              label={t('scatterDrop')}
            />
          </div>

          <div className="field-group" style={{ marginTop: 9 }}>
            <span className="field-label">{t('heightColormap')}</span>
            <select
              value={state.colormap}
              onChange={(e) => onChange({ colormap: e.target.value as ColormapName })}
            >
              {COLORMAP_OPTIONS.map((c) => (
                <option key={c.id} value={c.id}>
                  {getColormapLabel(c.id, c.label, locale)}
                </option>
              ))}
            </select>
          </div>

          {state.colormap === 'custom' && (
            <div className="custom-cmap-bar">
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{t('customStops')}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {([t('stopLow'), t('stopMid'), t('stopHigh')] as const).map((lbl, idx) => (
                  <div key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ColorPickerPopover
                      color={customStops[idx]}
                      customPalette={customPalette}
                      onChange={(hex) => updateStop(idx as 0 | 1 | 2, hex)}
                      onSaveCustomColor={onSaveCustomColor}
                      onRemoveCustomColor={onRemoveCustomColor}
                      size={16}
                      title={lbl}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{lbl}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {state.kind !== 'heatmap' ? (
        <section className="panel-card">
          <div className="field-label" style={{ marginBottom: 6 }}>
            <span>{t('cameraTitle')}</span>
            <button
              type="button"
              className="mode-switch-chip"
              onClick={() =>
                onChange({
                  azimuth: -38,
                  elevation: 28,
                  zoom: 1,
                  panScreenX: 0,
                  panScreenY: 0,
                  panX: 0,
                  panY: 0,
                })
              }
            >
              <IconReset size={11} /> {t('resetShort')}
            </button>
          </div>

          <div
            className="segmented"
            style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', marginBottom: 9 }}
          >
            {VIEW_PRESETS.map((p) => {
              const active = Math.abs(state.azimuth - p.az) < 2 && Math.abs(state.elevation - p.el) < 2;
              const pLabel = p.id === 'iso' ? t('viewIso') : p.id === 'xy' ? t('viewXY') : p.id === 'xz' ? t('viewXZ') : t('viewYZ');
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`segmented-btn ${active ? 'active' : ''}`}
                  onClick={() => onChange({ azimuth: p.az, elevation: p.el, panScreenX: 0, panScreenY: 0 })}
                >
                  {pLabel}
                </button>
              );
            })}
          </div>

          <div className="inline-grid-2">
            <div className="field-group">
              <span className="field-label tnum">{t('azimuth', { v: Math.round(state.azimuth) })}</span>
              <input
                type="range"
                min={-180}
                max={180}
                step={1}
                value={state.azimuth}
                onChange={(e) => onChange({ azimuth: Number(e.target.value) })}
                style={{ padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
            <div className="field-group">
              <span className="field-label tnum">{t('elevation', { v: Math.round(state.elevation) })}</span>
              <input
                type="range"
                min={-89}
                max={89}
                step={1}
                value={state.elevation}
                onChange={(e) => onChange({ elevation: Number(e.target.value) })}
                style={{ padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
            <div className="field-group">
              <span className="field-label tnum">{t('zoomLabel', { v: (state.zoom || 1).toFixed(2) })}</span>
              <input
                type="range"
                min={0.35}
                max={4.5}
                step={0.05}
                value={state.zoom || 1}
                onChange={(e) => onChange({ zoom: Number(e.target.value) })}
                style={{ padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
            {evalCheck?.isInfinite && (
              <div className="field-group">
                <span className="field-label tnum">{t('domainRadius', { v: fmtSci(state.viewSpan ?? 10, 3) })}</span>
                <input
                  type="range"
                  min={Math.log10(0.5)}
                  max={Math.log10(200)}
                  step={0.02}
                  value={Math.log10(Math.max(0.5, Math.min(200, state.viewSpan ?? 10)))}
                  onChange={(e) => onChange({ viewSpan: Math.pow(10, Number(e.target.value)) })}
                  style={{ padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
                />
              </div>
            )}
          </div>

          {evalCheck?.isInfinite && (
            <div style={{ marginTop: 8 }}>
              <SpringSwitch
                checked={Boolean(state.wheelZoomDomain)}
                onChange={(v) => onChange({ wheelZoomDomain: v })}
                label={t('wheelZoomDomain')}
              />
            </div>
          )}
        </section>
      ) : (
        evalCheck?.isInfinite && (
          <section className="panel-card">
            <div className="field-label" style={{ marginBottom: 4 }}>
              <span className="tnum">{t('domainRadius', { v: fmtSci(state.viewSpan ?? 10, 3) })}</span>
              <button
                type="button"
                className="mode-switch-chip"
                onClick={() => onChange({ panX: 0, panY: 0, viewSpan: 10 })}
              >
                <IconReset size={11} /> {t('resetShort')}
              </button>
            </div>
            <input
              type="range"
              min={Math.log10(0.5)}
              max={Math.log10(200)}
              step={0.02}
              value={Math.log10(Math.max(0.5, Math.min(200, state.viewSpan ?? 10)))}
              onChange={(e) => onChange({ viewSpan: Math.pow(10, Number(e.target.value)) })}
              style={{ width: '100%', padding: '4px 0', boxShadow: 'none', background: 'transparent' }}
            />
          </section>
        )
      )}
    </>
  );
};
