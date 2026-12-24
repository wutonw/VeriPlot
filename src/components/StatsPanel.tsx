import React, { useMemo } from 'react';
import type { BarGroupSeries, StatsChartKind, StatsState } from '../types';
import { computeHistogram, parseCategories } from '../engine/statsPlot';
import { fmtSci, parseSeriesWithConstants } from '../engine/math';
import { pickNextSeriesIdentity, SERIES_PALETTE } from '../engine/presets';
import { LatexMath, SpringSwitch } from './Primitives';
import { ColorPickerPopover } from './ColorPickerPopover';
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
  const hist = useMemo(() => (state.kind === 'histogram' ? computeHistogram(state) : null), [state]);

  const updateBarSeries = (id: string, patch: Partial<BarGroupSeries>) => {
    onChange({
      barSeries: state.barSeries.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const addBarSeries = () => {
    const idInfo = pickNextSeriesIdentity(state.barSeries, '数据组');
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
      label: cats[i] ?? `分项 ${i + 1}`,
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
              { id: 'bar', label: '柱状图' },
              { id: 'histogram', label: '直方图/正态' },
              { id: 'pie', label: '饼图/环形图' },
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
              <span className="field-label">X 轴标签</span>
              <input value={state.xLabel} onChange={(e) => onChange({ xLabel: e.target.value })} />
            </div>
            <div className="field-group">
              <span className="field-label">Y 轴标签</span>
              <input value={state.yLabel} onChange={(e) => onChange({ yLabel: e.target.value })} />
            </div>
          </div>
        )}
      </section>

      {state.kind === 'bar' && (
        <>
          <section className="panel-card">
            <div className="field-group">
              <span className="field-label">类别名称（逗号分隔）</span>
              <input
                value={state.categoriesText}
                onChange={(e) => onChange({ categoriesText: e.target.value })}
                placeholder="样品 A, 样品 B, 样品 C"
              />
            </div>
            <div style={{ marginTop: 8 }}>
              <SpringSwitch
                checked={state.barShowValues}
                onChange={(v) => onChange({ barShowValues: v })}
                label="柱顶标注数值"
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
                  title="自定义柱体颜色"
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
                  title="删除分组"
                >
                  <IconTrash size={14} />
                </button>
              </div>
              <div className="data-inputs">
                <div className="data-line-row">
                  <span className="axis-tag">数值</span>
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
                    placeholder="误差棒（可选，单值或数组）"
                  />
                </div>
              </div>
            </section>
          ))}

          <button type="button" className="btn-surface" style={{ justifyContent: 'center' }} onClick={addBarSeries}>
            <IconPlus size={14} />
            <span>添加对比分组</span>
          </button>
        </>
      )}

      {state.kind === 'histogram' && (
        <section className="panel-card">
          <div className="field-group">
            <span className="field-label">
              <span>重复测量原始数据</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>柱体颜色</span>
                <ColorPickerPopover
                  color={state.histColor}
                  customPalette={customPalette}
                  onChange={(c) => onChange({ histColor: c })}
                  onSaveCustomColor={onSaveCustomColor}
                  onRemoveCustomColor={onRemoveCustomColor}
                  align="right"
                  title="自定义直方图颜色"
                />
              </span>
            </span>
            <textarea
              rows={5}
              className="mono"
              value={state.histDataText}
              onChange={(e) => onChange({ histDataText: e.target.value })}
              placeholder="直接粘贴一列 Excel 测量数据..."
              style={{ resize: 'vertical', lineHeight: 1.55 }}
            />
          </div>

          <div className="inline-grid-2" style={{ marginTop: 9, alignItems: 'center' }}>
            <div className="field-group">
              <span className="field-label">
                分箱数：{state.histBins === 0 ? '自动 (Sturges)' : `${state.histBins} 组`}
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
              label="叠加高斯曲线"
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
                  <span>样本量 N = {hist.values.length}</span>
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
              <span className="field-label">分项名称（逗号分隔）</span>
              <input
                value={state.categoriesText}
                onChange={(e) => onChange({ categoriesText: e.target.value })}
                placeholder="散热损失, 探头延迟, 仪表精度..."
              />
            </div>
            <div className="field-group">
              <span className="field-label">对应数值（自动换算百分比）</span>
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
              <span className="field-label">各扇区自定义配色</span>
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
                      title={`修改「${sl.label}」颜色`}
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
              label="环形图模式"
            />
            <SpringSwitch
              checked={state.pieShowPercent}
              onChange={(v) => onChange({ pieShowPercent: v })}
              label="标注百分比"
            />
          </div>
        </section>
      )}
    </>
  );
};
