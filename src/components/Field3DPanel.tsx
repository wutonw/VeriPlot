import React, { useMemo } from 'react';
import type { Field3DKind, Field3DState } from '../types';
import { COLORMAP_OPTIONS, type ColormapName } from '../engine/colormaps';
import { expressionToLatex } from '../engine/expr';
import { evaluateSurfaceGrid } from '../engine/field3dPlot';
import { fmtSci } from '../engine/math';
import { LatexMath, SpringSwitch } from './Primitives';
import { ColorPickerPopover } from './ColorPickerPopover';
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
  const evalCheck = useMemo(
    () => (state.kind !== 'scatter3' ? evaluateSurfaceGrid(state, false, false) : null),
    [state]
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
              { id: 'surface', label: '3D 曲面' },
              { id: 'scatter3', label: '3D 散点轨迹' },
              { id: 'heatmap', label: '2D 热力等高' },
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
            <span className="field-label">X 轴</span>
            <input value={state.xLabel} onChange={(e) => onChange({ xLabel: e.target.value })} />
          </div>
          <div className="field-group">
            <span className="field-label">Y 轴</span>
            <input value={state.yLabel} onChange={(e) => onChange({ yLabel: e.target.value })} />
          </div>
          <div className="field-group">
            <span className="field-label">Z / 色标</span>
            <input value={state.zLabel} onChange={(e) => onChange({ zLabel: e.target.value })} />
          </div>
        </div>
      </section>

      {state.kind !== 'scatter3' ? (
        <section className="panel-card">
          <div className="field-group">
            <span className="field-label">二元函数表达式 z = f(x, y)</span>
            <input
              className="mono"
              value={state.exprZ}
              onChange={(e) => onChange({ exprZ: e.target.value })}
              placeholder="如：sinc(sqrt(x^2 + y^2)) 或 exp(-(x^2+y^2)/4)"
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
                    定义域：X [{fmtSci(evalCheck.xMin, 3)}, {fmtSci(evalCheck.xMax, 3)}] · 网格 {evalCheck.effectiveN}×{evalCheck.effectiveN}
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
              <span className="field-label">X 范围（留空自动）</span>
              <div className="inline-grid-2">
                <input
                  className="mono"
                  value={state.xMin}
                  onChange={(e) => onChange({ xMin: e.target.value })}
                  placeholder="自动"
                />
                <input
                  className="mono"
                  value={state.xMax}
                  onChange={(e) => onChange({ xMax: e.target.value })}
                  placeholder="自动"
                />
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">Y 范围（留空自动）</span>
              <div className="inline-grid-2">
                <input
                  className="mono"
                  value={state.yMin}
                  onChange={(e) => onChange({ yMin: e.target.value })}
                  placeholder="自动"
                />
                <input
                  className="mono"
                  value={state.yMax}
                  onChange={(e) => onChange({ yMax: e.target.value })}
                  placeholder="自动"
                />
              </div>
            </div>
          </div>

          <div className="inline-grid-2" style={{ marginTop: 9 }}>
            <div className="field-group">
              <span className="field-label">色图 Colormap</span>
              <select
                value={state.colormap}
                onChange={(e) => onChange({ colormap: e.target.value as ColormapName })}
              >
                {COLORMAP_OPTIONS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-group">
              <span className="field-label tnum">采样细度 ({state.gridN}×{state.gridN})</span>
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
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>三段配色：</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {(['低值色', '中值色', '高值色'] as const).map((lbl, idx) => (
                  <div key={lbl} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ColorPickerPopover
                      color={customStops[idx]}
                      customPalette={customPalette}
                      onChange={(hex) => updateStop(idx as 0 | 1 | 2, hex)}
                      onSaveCustomColor={onSaveCustomColor}
                      onRemoveCustomColor={onRemoveCustomColor}
                      size={16}
                      title={`选择${lbl}`}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{lbl.slice(0, 2)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ marginTop: 9, display: 'flex', flexDirection: 'column', gap: 7 }}>
            <SpringSwitch
              checked={Boolean(state.fullBleed)}
              onChange={(v) => onChange({ fullBleed: v })}
              label="全屏铺展（去外框，曲面铺满画布）"
            />
            {state.kind === 'surface' ? (
              <>
                {!state.fullBleed && (
                  <SpringSwitch
                    checked={state.showFloorContours !== false}
                    onChange={(v) => onChange({ showFloorContours: v })}
                    label="底面等高线投影 (surfc)"
                  />
                )}
                <SpringSwitch
                  checked={Boolean(state.showSurfaceContours)}
                  onChange={(v) => onChange({ showSurfaceContours: v })}
                  label="叠加曲面等高线"
                />
                <SpringSwitch
                  checked={state.showWireframe}
                  onChange={(v) => onChange({ showWireframe: v })}
                  label="叠加细腻等参网格线"
                />
                {(state.showFloorContours !== false || state.showSurfaceContours) && (
                  <div className="field-group" style={{ marginTop: 2 }}>
                    <span className="field-label tnum">等高线层数 ({state.contourLevels})</span>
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
                  label="叠加等高线"
                />
                <div className="field-group">
                  <span className="field-label tnum">层数 ({state.contourLevels})</span>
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
                placeholder="空间 X 坐标序列..."
              />
            </div>
            <div className="data-line-row">
              <span className="axis-tag">Y</span>
              <input
                className="data-input tnum"
                value={state.scatterYText}
                onChange={(e) => onChange({ scatterYText: e.target.value })}
                placeholder="空间 Y 坐标序列..."
              />
            </div>
            <div className="data-line-row">
              <span className="axis-tag">Z</span>
              <input
                className="data-input tnum"
                value={state.scatterZText}
                onChange={(e) => onChange({ scatterZText: e.target.value })}
                placeholder="空间 Z 坐标序列..."
              />
            </div>
          </div>

          <div className="inline-grid-2" style={{ marginTop: 9 }}>
            <SpringSwitch
              checked={state.scatterConnect}
              onChange={(v) => onChange({ scatterConnect: v })}
              label="依次连线轨迹"
            />
            <SpringSwitch
              checked={state.scatterDropLines}
              onChange={(v) => onChange({ scatterDropLines: v })}
              label="底面投影垂线"
            />
          </div>

          <div className="field-group" style={{ marginTop: 9 }}>
            <span className="field-label">高度配色 Colormap</span>
            <select
              value={state.colormap}
              onChange={(e) => onChange({ colormap: e.target.value as ColormapName })}
            >
              {COLORMAP_OPTIONS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          {state.colormap === 'custom' && (
            <div className="custom-cmap-bar">
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>三段配色：</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {(['低值色', '中值色', '高值色'] as const).map((lbl, idx) => (
                  <div key={lbl} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <ColorPickerPopover
                      color={customStops[idx]}
                      customPalette={customPalette}
                      onChange={(hex) => updateStop(idx as 0 | 1 | 2, hex)}
                      onSaveCustomColor={onSaveCustomColor}
                      onRemoveCustomColor={onRemoveCustomColor}
                      size={16}
                      title={`选择${lbl}`}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{lbl.slice(0, 2)}</span>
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
            <span>镜头视角与预设</span>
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
              <IconReset size={11} /> 复位
            </button>
          </div>

          <div
            className="segmented"
            style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', marginBottom: 9 }}
          >
            {VIEW_PRESETS.map((p) => {
              const active = Math.abs(state.azimuth - p.az) < 2 && Math.abs(state.elevation - p.el) < 2;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`segmented-btn ${active ? 'active' : ''}`}
                  onClick={() => onChange({ azimuth: p.az, elevation: p.el, panScreenX: 0, panScreenY: 0 })}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="inline-grid-2">
            <div className="field-group">
              <span className="field-label tnum">方位角 {Math.round(state.azimuth)}°</span>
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
              <span className="field-label tnum">俯仰角 {Math.round(state.elevation)}°</span>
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
              <span className="field-label tnum">镜头远近 {(state.zoom || 1).toFixed(2)}×</span>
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
                <span className="field-label tnum">定义域半径 ±{fmtSci(state.viewSpan ?? 10, 3)}</span>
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
                label="滚轮联动扩展定义域（默认仅缩放镜头，Alt+滚轮也可扩域）"
              />
            </div>
          )}
        </section>
      ) : (
        evalCheck?.isInfinite && (
          <section className="panel-card">
            <div className="field-label" style={{ marginBottom: 4 }}>
              <span className="tnum">定义域半径 ±{fmtSci(state.viewSpan ?? 10, 3)}</span>
              <button
                type="button"
                className="mode-switch-chip"
                onClick={() => onChange({ panX: 0, panY: 0, viewSpan: 10 })}
              >
                <IconReset size={11} /> 复位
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
