import React, { useEffect, useRef, useState } from 'react';
import { SERIES_PALETTE } from '../engine/presets';
import { useI18n } from '../i18n';
import { IconPlus } from './Icons';

const PRESET_SWATCHES = [
  ...SERIES_PALETTE,
  '#0f4c81', // Deep Navy
  '#2a9d8f', // Teal
  '#e76f51', // Terracotta
  '#52525b', // Academic Slate
];

interface ColorPickerPopoverProps {
  color: string;
  customPalette: string[];
  onChange: (nextColor: string) => void;
  onSaveCustomColor: (hex: string) => void;
  onRemoveCustomColor: (hex: string) => void;
  size?: number;
  title?: string;
  align?: 'left' | 'right';
}

function normalizeHex(input: string): string | null {
  const s = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s
      .split('')
      .map((c) => c + c)
      .join('')
      .toLowerCase()}`;
  }
  return null;
}

/**
 * 科研调色盘弹窗：
 * - 经典科研色板
 * - 支持系统取色器 + Hex 精确输入
 * - 一键收藏自定义颜色并持久化到本地，下次打开直接复用
 */
export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  customPalette,
  onChange,
  onSaveCustomColor,
  onRemoveCustomColor,
  size = 15,
  title,
  align = 'left',
}) => {
  const { t } = useI18n();
  const resolvedTitle = title ?? t('customColorDefault');
  const [open, setOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(color);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setHexDraft(color);
  }, [color]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const normalizedCurrent = normalizeHex(color) ?? '#1f77b4';
  const alreadySaved = customPalette.some((c) => c.toLowerCase() === normalizedCurrent);

  const handleHexChange = (val: string) => {
    setHexDraft(val);
    const parsed = normalizeHex(val);
    if (parsed) onChange(parsed);
  };

  return (
    <div ref={wrapRef} className="color-swatch-wrap">
      <button
        type="button"
        className="color-swatch"
        style={{ width: size, height: size, background: color }}
        onClick={() => setOpen((v) => !v)}
        title={resolvedTitle}
        aria-label={resolvedTitle}
      />

      {open && (
        <div
          className="palette-popover"
          style={align === 'right' ? { right: 0, left: 'auto' } : { left: 0 }}
        >
          <div className="palette-section-title">{t('sciPalette')}</div>
          <div className="palette-grid">
            {PRESET_SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                className="color-swatch"
                style={{
                  width: 18,
                  height: 18,
                  background: c,
                  boxShadow:
                    c.toLowerCase() === normalizedCurrent
                      ? `0 0 0 2px var(--bg-elevated), 0 0 0 3.8px ${c}`
                      : undefined,
                }}
                onClick={() => onChange(c)}
                title={c}
              />
            ))}
          </div>

          <div className="palette-section-title" style={{ marginTop: 8 }}>
            {t('customPick')}
          </div>
          <div className="palette-custom-row">
            <label className="native-color-btn" title={t('systemPickerTitle')}>
              <span className="native-color-preview" style={{ background: normalizedCurrent }} />
              <input
                type="color"
                value={normalizedCurrent}
                onChange={(e) => onChange(e.target.value)}
              />
            </label>
            <input
              type="text"
              className="mono"
              value={hexDraft}
              onChange={(e) => handleHexChange(e.target.value)}
              placeholder="#1f77b4"
              spellCheck={false}
              style={{ flex: 1, minWidth: 0, padding: '4px 7px', fontSize: 12 }}
            />
            <button
              type="button"
              className="btn-surface"
              style={{ padding: '4px 8px', fontSize: 11.5, whiteSpace: 'nowrap' }}
              disabled={alreadySaved}
              onClick={() => onSaveCustomColor(normalizedCurrent)}
              title={t('saveColorTitle')}
            >
              <IconPlus size={11} />
              <span>{alreadySaved ? t('savedShort') : t('saveShort')}</span>
            </button>
          </div>

          {customPalette.length > 0 && (
            <>
              <div className="palette-section-title" style={{ marginTop: 8 }}>
                <span>{t('savedPalette')}</span>
                <span style={{ fontWeight: 400, color: 'var(--text-tertiary)' }}>{t('rightClickRemove')}</span>
              </div>
              <div className="palette-grid">
                {customPalette.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="color-swatch"
                    style={{
                      width: 18,
                      height: 18,
                      background: c,
                      boxShadow:
                        c.toLowerCase() === normalizedCurrent
                          ? `0 0 0 2px var(--bg-elevated), 0 0 0 3.8px ${c}`
                          : undefined,
                    }}
                    onClick={() => onChange(c)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onRemoveCustomColor(c);
                    }}
                    title={t('savedSwatchTitle', { c })}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
