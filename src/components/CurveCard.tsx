import React, { useState } from 'react';
import type {
  BatchOperator,
  CurveSeries,
  FitComputation,
  FitType,
  LabelInterval,
  LineStyle,
  MarkerShape,
} from '../types';
import {
  applyBatchTransform,
  formatArrayToText,
  parseSeriesWithConstants,
  parseSingleConstant,
  tryParseTwoColumnPaste,
} from '../engine/math';
import { SERIES_PALETTE } from '../engine/presets';
import {
  IconAlert,
  IconChevronDown,
  IconCopy,
  IconEye,
  IconEyeOff,
  IconGrip,
  IconReset,
  IconTable,
  IconTrash,
  IconUndo,
} from './Icons';
import { FeedbackActionButton, LatexMath, SmoothCollapse, SpringSwitch } from './Primitives';
import { ColorPickerPopover } from './ColorPickerPopover';

const FIT_OPTIONS: Array<{ value: FitType; label: string }> = [
  { value: 'line', label: '折线' },
  { value: 'step', label: '阶跃' },
  { value: 'scatter', label: '散点' },
  { value: 'linear', label: '线性' },
  { value: 'poly', label: '多项式' },
  { value: 'exp', label: '指数' },
  { value: 'log', label: '对数' },
  { value: 'power', label: '幂函数' },
  { value: 'spline', label: '平滑插值' },
];

const MARKER_SHAPES: Array<{ value: MarkerShape; label: string; title: string }> = [
  { value: 'circle', label: '●', title: '圆点' },
  { value: 'square', label: '■', title: '方块' },
  { value: 'triangle', label: '▲', title: '三角' },
  { value: 'diamond', label: '◆', title: '菱形' },
  { value: 'cross', label: '×', title: '叉号' },
];

const BATCH_OPS: Array<{ value: BatchOperator; label: string; unary?: boolean }> = [
  { value: '+', label: '+' },
  { value: '-', label: '-' },
  { value: '*', label: '×' },
  { value: '/', label: '÷' },
  { value: 'pow', label: 'xⁿ' },
  { value: 'inv', label: '1/x', unary: true },
  { value: 'ln', label: 'ln(x)', unary: true },
  { value: 'log10', label: 'lg(x)', unary: true },
];

interface CurveCardProps {
  curve: CurveSeries;
  fit: FitComputation;
  isPolar: boolean;
  canDelete: boolean;
  isDragging: boolean;
  dragTranslateY: number;
  customPalette: string[];
  onChange: (patch: Partial<CurveSeries>) => void;
  onDelete: () => void;
  onDragStart: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onSaveCustomColor: (hex: string) => void;
  onRemoveCustomColor: (hex: string) => void;
  onNotify: (msg: string) => void;
}

export const CurveCard: React.FC<CurveCardProps> = ({
  curve,
  fit,
  isPolar,
  canDelete,
  isDragging,
  dragTranslateY,
  customPalette,
  onChange,
  onDelete,
  onDragStart,
  onSaveCustomColor,
  onRemoveCustomColor,
  onNotify,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const [opTarget, setOpTarget] = useState<'x' | 'y'>('y');
  const [opType, setOpType] = useState<BatchOperator>('*');
  const [opValue, setOpValue] = useState('1');
  const [opError, setOpError] = useState<string | null>(null);

  const isUnaryOp = BATCH_OPS.find((o) => o.value === opType)?.unary ?? false;

  const pushHistory = () => {
    const snap = { xText: curve.xText, yText: curve.yText, errYText: curve.errYText };
    return [...curve.history.slice(-14), snap];
  };

  // 智能识别 Excel / TSV 两列或三列粘贴
  const handleSmartPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text/plain');
    const parsed = tryParseTwoColumnPaste(text);
    if (parsed) {
      e.preventDefault();
      onChange({
        history: pushHistory(),
        xText: parsed.xText,
        yText: parsed.yText,
        errYText: parsed.errText ?? curve.errYText,
        excludedIndices: [],
      });
      onNotify(
        parsed.errText
          ? '已自动识别并导入 X、Y 与误差列数据'
          : '已自动识别 Excel 两列数据并填入 X / Y'
      );
    }
  };

  const handleApplyBatch = () => {
    setOpError(null);
    const rawText = opTarget === 'x' ? curve.xText : curve.yText;
    const parsed = parseSeriesWithConstants(rawText);
    if (parsed.error) {
      setOpError(parsed.error);
      return;
    }
    const operand = isUnaryOp ? 1 : parseSingleConstant(opValue, NaN);
    if (!isUnaryOp && !Number.isFinite(operand)) {
      setOpError('请输入有效的操作数（支持 p / e）');
      return;
    }
    const { result, error } = applyBatchTransform(parsed.values, opType, operand);
    if (error || !result) {
      setOpError(error ?? '运算失败');
      return;
    }
    const formatted = formatArrayToText(result);
    onChange({
      history: pushHistory(),
      ...(opTarget === 'x' ? { xText: formatted } : { yText: formatted }),
    });
    onNotify(`已对 ${opTarget.toUpperCase()} 列应用变换，可随时撤销`);
  };

  const handleUndo = () => {
    if (curve.history.length === 0) return;
    const prev = curve.history[curve.history.length - 1];
    onChange({
      xText: prev.xText,
      yText: prev.yText,
      errYText: prev.errYText,
      history: curve.history.slice(0, -1),
    });
    onNotify('已撤销上一次数据变换');
  };

  // 表格模式行编辑辅助
  const tableRows = (() => {
    const xs = curve.xText.trim() ? curve.xText.trim().split(/[\s,;，；\t]+/).filter(Boolean) : [];
    const ys = curve.yText.trim() ? curve.yText.trim().split(/[\s,;，；\t]+/).filter(Boolean) : [];
    const len = Math.max(xs.length, ys.length, 1);
    return Array.from({ length: len }, (_, i) => ({
      x: xs[i] ?? '',
      y: ys[i] ?? '',
    }));
  })();

  const updateTableCell = (rowIdx: number, col: 'x' | 'y', val: string) => {
    const rows = tableRows.map((r) => ({ ...r }));
    rows[rowIdx][col] = val;
    onChange({
      xText: rows.map((r) => r.x).filter((s) => s !== '').join(', '),
      yText: rows.map((r) => r.y).filter((s) => s !== '').join(', '),
    });
  };

  const addTableRow = () => {
    const nextX = curve.xText.trim() ? `${curve.xText.trim()}, 0` : '0';
    const nextY = curve.yText.trim() ? `${curve.yText.trim()}, 0` : '0';
    onChange({ xText: nextX, yText: nextY });
  };

  return (
    <div
      className={`panel-card ${isDragging ? 'dragging' : ''}`}
      style={{
        transform: dragTranslateY !== 0 ? `translate3d(0, ${dragTranslateY.toFixed(1)}px, 0)` : undefined,
        opacity: curve.visible ? 1 : 0.62,
      }}
    >
      {/* 卡片顶栏：拖拽手柄 + 颜色点 + 曲线名 + 快捷/表格切换 + 显隐 + 删除 */}
      <div className="curve-head">
        <button
          type="button"
          className="drag-handle"
          onPointerDown={onDragStart}
          title="按住拖拽排序"
          aria-label="拖拽排序曲线"
        >
          <IconGrip size={14} />
        </button>

        <ColorPickerPopover
          color={curve.color}
          customPalette={customPalette}
          onChange={(c) => onChange({ color: c })}
          onSaveCustomColor={onSaveCustomColor}
          onRemoveCustomColor={onRemoveCustomColor}
          title="自定义曲线颜色与调色盘"
        />

        <input
          type="text"
          className="curve-name-input"
          value={curve.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="曲线名称"
        />

        {curve.kind === 'formula' ? (
          <span className="mode-switch-chip" style={{ color: 'var(--accent)', background: 'var(--accent-soft)' }}>
            f(x) 仿真
          </span>
        ) : (
          <button
            type="button"
            className="mode-switch-chip"
            onClick={() => onChange({ inputMode: curve.inputMode === 'quick' ? 'table' : 'quick' })}
            title={curve.inputMode === 'quick' ? '切换到逐点表格编辑' : '切回单行快捷输入'}
          >
            <IconTable size={12} /> {curve.inputMode === 'quick' ? '表格' : '单行'}
          </button>
        )}

        <button
          type="button"
          className="btn-icon"
          onClick={() => onChange({ visible: !curve.visible })}
          title={curve.visible ? '隐藏曲线' : '显示曲线'}
        >
          {curve.visible ? <IconEye size={15} /> : <IconEyeOff size={15} />}
        </button>

        {canDelete && (
          <button type="button" className="btn-icon danger" onClick={onDelete} title="删除曲线">
            <IconTrash size={14} />
          </button>
        )}
      </div>

      {/* 理论公式 / 参数方程仿真模式 */}
      {curve.kind === 'formula' ? (
        <div className="data-inputs">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div className="segmented">
              <button
                type="button"
                className={`segmented-btn ${(curve.formulaMode ?? 'explicit') === 'explicit' ? 'active' : ''}`}
                onClick={() => onChange({ formulaMode: 'explicit' })}
              >
                {isPolar ? '极坐标 ρ(θ)' : '显式 y = f(x)'}
              </button>
              <button
                type="button"
                className={`segmented-btn ${curve.formulaMode === 'parametric' ? 'active' : ''}`}
                onClick={() => onChange({ formulaMode: 'parametric' })}
              >
                参数 x(t), y(t)
              </button>
            </div>
            <select
              value={curve.lineStyle}
              onChange={(e) => onChange({ lineStyle: e.target.value as LineStyle })}
              style={{ width: 72, padding: '4px 6px', fontSize: 12 }}
              aria-label="线型"
            >
              <option value="solid">实线</option>
              <option value="dashed">虚线</option>
              <option value="dotted">点线</option>
            </select>
          </div>

          {curve.formulaMode === 'parametric' ? (
            <>
              <div className="data-line-row">
                <span className="axis-tag">x(t)</span>
                <input
                  type="text"
                  className="data-input tnum"
                  value={curve.exprX ?? ''}
                  onChange={(e) => onChange({ exprX: e.target.value })}
                  placeholder="如：sin(3*t)"
                  spellCheck={false}
                />
              </div>
              <div className="data-line-row">
                <span className="axis-tag">y(t)</span>
                <input
                  type="text"
                  className="data-input tnum"
                  value={curve.exprY ?? ''}
                  onChange={(e) => onChange({ exprY: e.target.value })}
                  placeholder="如：sin(4*t + pi/2)"
                  spellCheck={false}
                />
              </div>
            </>
          ) : (
            <div className="data-line-row">
              <span className="axis-tag">{isPolar ? 'ρ(θ)' : 'f(x)'}</span>
              <input
                type="text"
                className="data-input tnum"
                value={curve.exprY ?? ''}
                onChange={(e) => onChange({ exprY: e.target.value })}
                placeholder="如：5*exp(-0.2*x)*cos(2*pi*x) 或 sin(x)/x"
                spellCheck={false}
              />
            </div>
          )}

          <div className="inline-grid-2">
            <div className="field-group">
              <span className="field-label">{curve.formulaMode === 'parametric' ? 't 起点' : isPolar ? 'θ 起点' : 'X 起点（留空无限）'}</span>
              <input
                className="mono"
                value={curve.domainMin ?? ''}
                onChange={(e) => onChange({ domainMin: e.target.value })}
                placeholder={curve.formulaMode === 'parametric' ? '0' : '留空无限延伸'}
              />
            </div>
            <div className="field-group">
              <span className="field-label">{curve.formulaMode === 'parametric' ? 't 终点' : isPolar ? 'θ 终点' : 'X 终点（留空无限）'}</span>
              <input
                className="mono"
                value={curve.domainMax ?? ''}
                onChange={(e) => onChange({ domainMax: e.target.value })}
                placeholder={curve.formulaMode === 'parametric' ? '2p' : '留空无限延伸'}
              />
            </div>
          </div>

          <div className="inline-grid-2" style={{ paddingTop: 2 }}>
            <div className="field-group">
              <span className="field-label">归属 Y 轴</span>
              <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                <button
                  type="button"
                  className={`segmented-btn ${(curve.yAxis ?? 'left') === 'left' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'left' })}
                >
                  左 Y
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${curve.yAxis === 'right' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'right' })}
                >
                  右 Y
                </button>
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">Y 堆叠偏移</span>
              <input
                className="mono"
                type="number"
                step="any"
                value={curve.yOffset ?? 0}
                onChange={(e) => onChange({ yOffset: Number(e.target.value) || 0 })}
              />
            </div>
          </div>

          <div style={{ paddingTop: 2 }}>
            <SpringSwitch
              checked={curve.showFormula}
              onChange={(v) => onChange({ showFormula: v })}
              label="在图内标注公式"
            />
          </div>
        </div>
      ) : (
      <>
      {/* 数据输入：默认极简单行模式，支持直接粘贴 Excel 两列 */}
      {curve.inputMode === 'quick' ? (
        <div className="data-inputs">
          <div className="data-line-row">
            <span className="axis-tag">{isPolar ? 'θ' : 'X'}</span>
            <input
              type="text"
              className="data-input tnum"
              value={curve.xText}
              onChange={(e) => onChange({ xText: e.target.value })}
              onPaste={handleSmartPaste}
              placeholder={isPolar ? '0, p/6, p/3, p/2 ...（支持直接粘贴两列）' : '1, 2, 3, 4 ...（支持 p/e 或粘贴 Excel 两列）'}
              spellCheck={false}
            />
          </div>
          <div className="data-line-row">
            <span className="axis-tag">{isPolar ? 'ρ' : 'Y'}</span>
            <input
              type="text"
              className="data-input tnum"
              value={curve.yText}
              onChange={(e) => onChange({ yText: e.target.value })}
              onPaste={handleSmartPaste}
              placeholder="对应纵坐标数据..."
              spellCheck={false}
            />
          </div>
        </div>
      ) : (
        <div className="mini-table-wrap">
          <table className="mini-table tnum">
            <thead>
              <tr>
                <th style={{ width: 28 }}>#</th>
                <th>{isPolar ? 'θ (rad)' : 'X'}</th>
                <th>{isPolar ? 'ρ' : 'Y'}</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row, idx) => (
                <tr key={idx}>
                  <td style={{ color: 'var(--text-tertiary)', paddingLeft: 6 }}>{idx + 1}</td>
                  <td>
                    <input
                      className="mono"
                      value={row.x}
                      onChange={(e) => updateTableCell(idx, 'x', e.target.value)}
                      onPaste={handleSmartPaste}
                    />
                  </td>
                  <td>
                    <input
                      className="mono"
                      value={row.y}
                      onChange={(e) => updateTableCell(idx, 'y', e.target.value)}
                      onPaste={handleSmartPaste}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            className="btn-ghost"
            style={{ width: '100%', justifyContent: 'center', marginTop: 4, fontSize: 12 }}
            onClick={addTableRow}
          >
            + 追加一行数据点
          </button>
        </div>
      )}

      {/* 拟合方式药丸 */}
      <div className="fit-pills">
        {FIT_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={`fit-pill ${curve.fitType === opt.value ? 'active' : ''}`}
            onClick={() => onChange({ fitType: opt.value })}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* 多项式阶数步进器（仅选中多项式时丝滑展开） */}
      <SmoothCollapse open={curve.fitType === 'poly'}>
        <div className="degree-row">
          <span>多项式阶数</span>
          <div className="stepper tnum">
            <button
              type="button"
              onClick={() => onChange({ degree: Math.max(1, curve.degree - 1) })}
              aria-label="降低阶数"
            >
              −
            </button>
            <span>{curve.degree}</span>
            <button
              type="button"
              onClick={() => onChange({ degree: Math.min(8, curve.degree + 1) })}
              aria-label="提高阶数"
            >
              +
            </button>
          </div>
          <span style={{ color: 'var(--text-tertiary)', fontSize: 11.5 }}>建议 2–4 阶防过拟合</span>
        </div>
      </SmoothCollapse>
      </>
      )}

      {/* 实时 LaTeX 拟合公式与统计指标（KaTeX 出版级渲染 + 一键复制 LaTeX 源码） */}
      {fit.formulaLatex && !fit.parseError && (
        <div className="formula-strip">
          <div className="formula-strip-top">
            <div className="formula-main tnum">
              <LatexMath tex={fit.formulaLatex} />
            </div>
            <FeedbackActionButton
              className="btn-ghost"
              icon={<IconCopy size={13} />}
              label="LaTeX"
              doneLabel="已复制"
              title="复制 LaTeX 公式代码（可直接粘贴到 Word/Overleaf/Typora）"
              onAction={async () => {
                const texCopy =
                  fit.r2 !== null
                    ? `$${fit.formulaLatex},\\; R^2 = ${fit.r2.toFixed(4)}$`
                    : `$${fit.formulaLatex}$`;
                await navigator.clipboard?.writeText(texCopy).catch(() => {});
              }}
            />
          </div>
          <div className="formula-meta tnum">
            {fit.r2 !== null && (
              <span className="r2-chip">
                <LatexMath tex={`R^2 = ${fit.r2.toFixed(4)}`} />
              </span>
            )}
            {fit.paramsSummary && <span>{fit.paramsSummary}</span>}
          </div>
        </div>
      )}

      {/* 校验提示（不说教，直指问题和修法） */}
      {fit.parseError && (
        <div className="alert-strip error">
          <IconAlert size={14} />
          <span>{fit.parseError}</span>
        </div>
      )}
      {!fit.parseError && fit.warning && (
        <div className="alert-strip warn">
          <IconAlert size={14} />
          <span>{fit.warning}</span>
        </div>
      )}

      {/* 底部操作条：更多设置折叠（仅数据曲线显示） + 异常点恢复 */}
      {curve.kind !== 'formula' && (
      <>
      <div className="curve-footer-bar">
        <button
          type="button"
          className="collapse-toggle"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
        >
          <IconChevronDown size={14} className={`chevron ${moreOpen ? 'open' : ''}`} />
          <span>{moreOpen ? '收起高级设置' : '误差棒 / 延伸 / 批量运算'}</span>
        </button>

        {curve.excludedIndices.length > 0 && (
          <button
            type="button"
            className="outlier-chip tnum"
            onClick={() => onChange({ excludedIndices: [] })}
            title="恢复所有被剔除的数据点"
          >
            <IconReset size={11} />
            已剔除 {curve.excludedIndices.length} 点 · 恢复
          </button>
        )}
      </div>

      {/* 铁律 7：Grid 0fr → 1fr 丝滑折叠高级面板 */}
      <SmoothCollapse open={moreOpen}>
        <div className="drawer-content">
          {/* 归属轴 / 标记形状 / 堆叠偏移 */}
          <div className="inline-grid-3">
            <div className="field-group">
              <span className="field-label">归属 Y 轴</span>
              <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                <button
                  type="button"
                  className={`segmented-btn ${(curve.yAxis ?? 'left') === 'left' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'left' })}
                >
                  左
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${curve.yAxis === 'right' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'right' })}
                >
                  右
                </button>
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">标记形状</span>
              <select
                value={curve.markerShape ?? 'circle'}
                onChange={(e) => onChange({ markerShape: e.target.value as MarkerShape })}
              >
                {MARKER_SHAPES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label} {m.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-group">
              <span className="field-label">Y 堆叠偏移</span>
              <input
                className="mono"
                type="number"
                step="any"
                value={curve.yOffset ?? 0}
                onChange={(e) => onChange({ yOffset: Number(e.target.value) || 0 })}
              />
            </div>
          </div>

          {/* 误差棒与外推延伸 */}
          <div className="inline-grid-3">
            <div className="field-group">
              <span className="field-label">误差棒 ±ΔY</span>
              <input
                className="mono"
                value={curve.errYText}
                onChange={(e) => onChange({ errYText: e.target.value })}
                placeholder="单值或数组"
              />
            </div>
            <div className="field-group">
              <span className="field-label">前延伸</span>
              <input
                className="mono"
                value={curve.extendLeft}
                onChange={(e) => onChange({ extendLeft: e.target.value })}
                placeholder="0"
              />
            </div>
            <div className="field-group">
              <span className="field-label">后延伸</span>
              <input
                className="mono"
                value={curve.extendRight}
                onChange={(e) => onChange({ extendRight: e.target.value })}
                placeholder="0"
              />
            </div>
          </div>

          {/* 批量列变换 + 一键撤销 */}
          <div className="field-group">
            <span className="field-label">
              <span>列批量变换</span>
              {curve.history.length > 0 && (
                <button
                  type="button"
                  className="mode-switch-chip"
                  onClick={handleUndo}
                  title="撤销上一次数据变换"
                >
                  <IconUndo size={11} /> 撤销 ({curve.history.length})
                </button>
              )}
            </span>
            <div className="batch-row">
              <select
                value={opTarget}
                onChange={(e) => setOpTarget(e.target.value as 'x' | 'y')}
                aria-label="运算目标列"
              >
                <option value="x">{isPolar ? 'θ' : 'X'}</option>
                <option value="y">{isPolar ? 'ρ' : 'Y'}</option>
              </select>
              <select
                value={opType}
                onChange={(e) => setOpType(e.target.value as BatchOperator)}
                aria-label="运算符"
              >
                {BATCH_OPS.map((op) => (
                  <option key={op.value} value={op.value}>
                    {op.label}
                  </option>
                ))}
              </select>
              <input
                className="mono"
                value={isUnaryOp ? '—' : opValue}
                disabled={isUnaryOp}
                onChange={(e) => setOpValue(e.target.value)}
                placeholder="数值"
              />
              <button type="button" className="btn-surface" style={{ padding: '5px 10px', fontSize: 12 }} onClick={handleApplyBatch}>
                应用
              </button>
            </div>
            {opError && (
              <span style={{ color: 'var(--danger)', fontSize: 11.5 }}>{opError}</span>
            )}
          </div>

          {/* 样式微调 */}
          <div className="inline-grid-3">
            <div className="field-group">
              <span className="field-label">线型</span>
              <select
                value={curve.lineStyle}
                onChange={(e) => onChange({ lineStyle: e.target.value as LineStyle })}
              >
                <option value="solid">实线</option>
                <option value="dashed">虚线</option>
                <option value="dotted">点线</option>
              </select>
            </div>
            <div className="field-group">
              <span className="field-label">线宽 ({curve.lineWidth}px)</span>
              <input
                type="range"
                min={1}
                max={4.5}
                step={0.5}
                value={curve.lineWidth}
                onChange={(e) => onChange({ lineWidth: Number(e.target.value) })}
                style={{ padding: '6px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
            <div className="field-group">
              <span className="field-label">点大小 ({curve.markerSize})</span>
              <input
                type="range"
                min={0}
                max={9}
                step={0.5}
                value={curve.markerSize}
                onChange={(e) => onChange({ markerSize: Number(e.target.value) })}
                style={{ padding: '6px 0', boxShadow: 'none', background: 'transparent' }}
              />
            </div>
          </div>

          {/* 标注选项 */}
          <div className="inline-grid-2">
            <SpringSwitch
              checked={curve.showFormula}
              onChange={(v) => onChange({ showFormula: v })}
              label="图内显示公式"
            />
            <SpringSwitch
              checked={curve.showXValues || curve.showYValues}
              onChange={(v) => onChange({ showXValues: v, showYValues: v })}
              label="显示点坐标"
            />
          </div>

          <SmoothCollapse open={curve.showXValues || curve.showYValues}>
            <div className="inline-grid-3" style={{ paddingTop: 4 }}>
              <SpringSwitch
                checked={curve.showXValues}
                onChange={(v) => onChange({ showXValues: v })}
                label="标 X"
              />
              <SpringSwitch
                checked={curve.showYValues}
                onChange={(v) => onChange({ showYValues: v })}
                label="标 Y"
              />
              <select
                value={curve.labelInterval}
                onChange={(e) => onChange({ labelInterval: Number(e.target.value) as LabelInterval })}
                aria-label="坐标显示间隔"
              >
                <option value={1}>每个点</option>
                <option value={2}>每隔 2 点</option>
                <option value={5}>每隔 5 点</option>
                <option value={10}>每隔 10 点</option>
              </select>
            </div>
          </SmoothCollapse>
        </div>
      </SmoothCollapse>
      </>
      )}
    </div>
  );
};
