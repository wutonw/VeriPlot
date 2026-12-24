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
import { useI18n } from '../i18n';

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
  const { t } = useI18n();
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
        parsed.errText ? t('toastPasted3') : t('toastPasted2')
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
      setOpError(t('invalidOperand'));
      return;
    }
    const { result, error } = applyBatchTransform(parsed.values, opType, operand);
    if (error || !result) {
      setOpError(error ?? t('transformFailed'));
      return;
    }
    const formatted = formatArrayToText(result);
    onChange({
      history: pushHistory(),
      ...(opTarget === 'x' ? { xText: formatted } : { yText: formatted }),
    });
    onNotify(t('toastTransformed', { col: opTarget.toUpperCase() }));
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
    onNotify(t('toastUndoTransform'));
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
          title={t('dragSortTitle')}
          aria-label={t('dragSortAria')}
        >
          <IconGrip size={14} />
        </button>

        <ColorPickerPopover
          color={curve.color}
          customPalette={customPalette}
          onChange={(c) => onChange({ color: c })}
          onSaveCustomColor={onSaveCustomColor}
          onRemoveCustomColor={onRemoveCustomColor}
          title={t('customCurveColor')}
        />

        <input
          type="text"
          className="curve-name-input"
          value={curve.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder={t('curveNamePlaceholder')}
        />

        {curve.kind === 'formula' ? (
          <span className="mode-switch-chip" style={{ color: 'var(--accent)', background: 'var(--accent-soft)' }}>
            {t('simBadge')}
          </span>
        ) : (
          <button
            type="button"
            className="mode-switch-chip"
            onClick={() => onChange({ inputMode: curve.inputMode === 'quick' ? 'table' : 'quick' })}
            title={curve.inputMode === 'quick' ? t('toTableTitle') : t('toQuickTitle')}
          >
            <IconTable size={12} /> {curve.inputMode === 'quick' ? t('tableBtn') : t('inlineBtn')}
          </button>
        )}

        <button
          type="button"
          className="btn-icon"
          onClick={() => onChange({ visible: !curve.visible })}
          title={curve.visible ? t('hideCurve') : t('showCurve')}
        >
          {curve.visible ? <IconEye size={15} /> : <IconEyeOff size={15} />}
        </button>

        {canDelete && (
          <button type="button" className="btn-icon danger" onClick={onDelete} title={t('deleteCurve')}>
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
                {isPolar ? t('polarExplicit') : t('explicitMode')}
              </button>
              <button
                type="button"
                className={`segmented-btn ${curve.formulaMode === 'parametric' ? 'active' : ''}`}
                onClick={() => onChange({ formulaMode: 'parametric' })}
              >
                {t('parametricMode')}
              </button>
            </div>
            <select
              value={curve.lineStyle}
              onChange={(e) => onChange({ lineStyle: e.target.value as LineStyle })}
              style={{ width: 72, padding: '4px 6px', fontSize: 12 }}
              aria-label={t('lineStyleAria')}
            >
              <option value="solid">{t('lineSolid')}</option>
              <option value="dashed">{t('lineDashed')}</option>
              <option value="dotted">{t('lineDotted')}</option>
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
                  placeholder={t('exprXPlaceholder')}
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
                  placeholder={t('exprYParamPlaceholder')}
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
                placeholder={t('exprYPlaceholder')}
                spellCheck={false}
              />
            </div>
          )}

          <div className="inline-grid-2">
            <div className="field-group">
              <span className="field-label">{curve.formulaMode === 'parametric' ? t('tStart') : isPolar ? t('thetaStart') : t('xStartInf')}</span>
              <input
                className="mono"
                value={curve.domainMin ?? ''}
                onChange={(e) => onChange({ domainMin: e.target.value })}
                placeholder={curve.formulaMode === 'parametric' ? '0' : t('blankInfPlaceholder')}
              />
            </div>
            <div className="field-group">
              <span className="field-label">{curve.formulaMode === 'parametric' ? t('tEnd') : isPolar ? t('thetaEnd') : t('xEndInf')}</span>
              <input
                className="mono"
                value={curve.domainMax ?? ''}
                onChange={(e) => onChange({ domainMax: e.target.value })}
                placeholder={curve.formulaMode === 'parametric' ? '2p' : t('blankInfPlaceholder')}
              />
            </div>
          </div>

          <div className="inline-grid-2" style={{ paddingTop: 2 }}>
            <div className="field-group">
              <span className="field-label">{t('assignYAxis')}</span>
              <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                <button
                  type="button"
                  className={`segmented-btn ${(curve.yAxis ?? 'left') === 'left' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'left' })}
                >
                  {t('leftY')}
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${curve.yAxis === 'right' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'right' })}
                >
                  {t('rightY')}
                </button>
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">{t('yOffset')}</span>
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
              label={t('showFormulaInPlot')}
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
              placeholder={isPolar ? t('xPastePolar') : t('xPasteCart')}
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
              placeholder={t('yPlaceholder')}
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
            {t('appendRow')}
          </button>
        </div>
      )}

      {/* 拟合方式药丸 */}
      <div className="fit-pills">
        {FIT_OPTIONS.map((opt) => {
          const fitLbl =
            opt.value === 'line' ? t('fitLine')
            : opt.value === 'step' ? t('fitStep')
            : opt.value === 'scatter' ? t('fitScatter')
            : opt.value === 'linear' ? t('fitLinear')
            : opt.value === 'poly' ? t('fitPoly')
            : opt.value === 'exp' ? t('fitExp')
            : opt.value === 'log' ? t('fitLog')
            : opt.value === 'power' ? t('fitPower')
            : t('fitSpline');
          return (
            <button
              key={opt.value}
              type="button"
              className={`fit-pill ${curve.fitType === opt.value ? 'active' : ''}`}
              onClick={() => onChange({ fitType: opt.value })}
            >
              {fitLbl}
            </button>
          );
        })}
      </div>

      {/* 多项式阶数步进器（仅选中多项式时丝滑展开） */}
      <SmoothCollapse open={curve.fitType === 'poly'}>
        <div className="degree-row">
          <span>{t('polyDegree')}</span>
          <div className="stepper tnum">
            <button
              type="button"
              onClick={() => onChange({ degree: Math.max(1, curve.degree - 1) })}
              aria-label={t('degDecAria')}
            >
              −
            </button>
            <span>{curve.degree}</span>
            <button
              type="button"
              onClick={() => onChange({ degree: Math.min(8, curve.degree + 1) })}
              aria-label={t('degIncAria')}
            >
              +
            </button>
          </div>
          <span style={{ color: 'var(--text-tertiary)', fontSize: 11.5 }}>{t('polyHint')}</span>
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
              doneLabel={t('copied')}
              title={t('copyLatexTitle')}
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
          <span>{moreOpen ? t('collapseMore') : t('expandMore')}</span>
        </button>

        {curve.excludedIndices.length > 0 && (
          <button
            type="button"
            className="outlier-chip tnum"
            onClick={() => onChange({ excludedIndices: [] })}
            title={t('excludedRestoreTitle')}
          >
            <IconReset size={11} />
            {t('excludedRestore', { n: curve.excludedIndices.length })}
          </button>
        )}
      </div>

      {/* 铁律 7：Grid 0fr → 1fr 丝滑折叠高级面板 */}
      <SmoothCollapse open={moreOpen}>
        <div className="drawer-content">
          {/* 归属轴 / 标记形状 / 堆叠偏移 */}
          <div className="inline-grid-3">
            <div className="field-group">
              <span className="field-label">{t('assignYAxis')}</span>
              <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                <button
                  type="button"
                  className={`segmented-btn ${(curve.yAxis ?? 'left') === 'left' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'left' })}
                >
                  {t('leftShort')}
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${curve.yAxis === 'right' ? 'active' : ''}`}
                  onClick={() => onChange({ yAxis: 'right' })}
                >
                  {t('rightShort')}
                </button>
              </div>
            </div>
            <div className="field-group">
              <span className="field-label">{t('markerShape')}</span>
              <select
                value={curve.markerShape ?? 'circle'}
                onChange={(e) => onChange({ markerShape: e.target.value as MarkerShape })}
              >
                {MARKER_SHAPES.map((m) => {
                  const sTitle =
                    m.value === 'circle' ? t('shapeCircle')
                    : m.value === 'square' ? t('shapeSquare')
                    : m.value === 'triangle' ? t('shapeTriangle')
                    : m.value === 'diamond' ? t('shapeDiamond')
                    : t('shapeCross');
                  return (
                    <option key={m.value} value={m.value}>
                      {m.label} {sTitle}
                    </option>
                  );
                })}
              </select>
            </div>
            <div className="field-group">
              <span className="field-label">{t('yOffset')}</span>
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
              <span className="field-label">{t('errorBarLabel')}</span>
              <input
                className="mono"
                value={curve.errYText}
                onChange={(e) => onChange({ errYText: e.target.value })}
                placeholder={t('errorBarPlaceholder')}
              />
            </div>
            <div className="field-group">
              <span className="field-label">{t('extendLeft')}</span>
              <input
                className="mono"
                value={curve.extendLeft}
                onChange={(e) => onChange({ extendLeft: e.target.value })}
                placeholder="0"
              />
            </div>
            <div className="field-group">
              <span className="field-label">{t('extendRight')}</span>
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
              <span>{t('batchTransform')}</span>
              {curve.history.length > 0 && (
                <button
                  type="button"
                  className="mode-switch-chip"
                  onClick={handleUndo}
                  title={t('undoTransformTitle')}
                >
                  <IconUndo size={11} /> {t('undoCount', { n: curve.history.length })}
                </button>
              )}
            </span>
            <div className="batch-row">
              <select
                value={opTarget}
                onChange={(e) => setOpTarget(e.target.value as 'x' | 'y')}
                aria-label={t('opColAria')}
              >
                <option value="x">{isPolar ? 'θ' : 'X'}</option>
                <option value="y">{isPolar ? 'ρ' : 'Y'}</option>
              </select>
              <select
                value={opType}
                onChange={(e) => setOpType(e.target.value as BatchOperator)}
                aria-label={t('opAria')}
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
                placeholder={t('valuePlaceholder')}
              />
              <button type="button" className="btn-surface" style={{ padding: '5px 10px', fontSize: 12 }} onClick={handleApplyBatch}>
                {t('applyBtn')}
              </button>
            </div>
            {opError && (
              <span style={{ color: 'var(--danger)', fontSize: 11.5 }}>{opError}</span>
            )}
          </div>

          {/* 样式微调 */}
          <div className="inline-grid-3">
            <div className="field-group">
              <span className="field-label">{t('lineStyleLabel')}</span>
              <select
                value={curve.lineStyle}
                onChange={(e) => onChange({ lineStyle: e.target.value as LineStyle })}
              >
                <option value="solid">{t('lineSolid')}</option>
                <option value="dashed">{t('lineDashed')}</option>
                <option value="dotted">{t('lineDotted')}</option>
              </select>
            </div>
            <div className="field-group">
              <span className="field-label">{t('lineWidthLabel', { w: curve.lineWidth })}</span>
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
              <span className="field-label">{t('markerSizeLabel', { s: curve.markerSize })}</span>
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
              label={t('showFormulaInPlot')}
            />
            <SpringSwitch
              checked={curve.showXValues || curve.showYValues}
              onChange={(v) => onChange({ showXValues: v, showYValues: v })}
              label={t('showCoords')}
            />
          </div>

          <SmoothCollapse open={curve.showXValues || curve.showYValues}>
            <div className="inline-grid-3" style={{ paddingTop: 4 }}>
              <SpringSwitch
                checked={curve.showXValues}
                onChange={(v) => onChange({ showXValues: v })}
                label={t('labelX')}
              />
              <SpringSwitch
                checked={curve.showYValues}
                onChange={(v) => onChange({ showYValues: v })}
                label={t('labelY')}
              />
              <select
                value={curve.labelInterval}
                onChange={(e) => onChange({ labelInterval: Number(e.target.value) as LabelInterval })}
                aria-label={t('labelIntervalAria')}
              >
                <option value={1}>{t('every1')}</option>
                <option value={2}>{t('every2')}</option>
                <option value={5}>{t('every5')}</option>
                <option value={10}>{t('every10')}</option>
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
