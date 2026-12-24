import React, { useMemo } from 'react';
import katex from 'katex';
import { SPRING_POP, useAutoResetFeedback, useSpringValue } from '../utils/spring';
import { IconCheck } from './Icons';

/**
 * 离线 KaTeX 真 LaTeX 数学公式渲染组件（零网络依赖，出版级排版）
 */
export const LatexMath: React.FC<{
  tex: string;
  displayMode?: boolean;
  className?: string;
}> = ({ tex, displayMode = false, className = '' }) => {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode,
        output: 'html',
        throwOnError: false,
        strict: false,
        trust: false,
      });
    } catch {
      return tex;
    }
  }, [tex, displayMode]);

  return (
    <span
      key={tex}
      className={`latex-math-reveal ${className}`.trim()}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

/**
 * 铁律 4：流式打字组件
 * 单字 90ms 从 blur(6px) 到清晰，缓动 cubic-bezier(.215,.61,.355,1)，相邻字错开 30ms 晕开
 */
export const StreamText: React.FC<{
  text: string;
  className?: string;
}> = ({ text, className }) => {
  const chars = Array.from(text);
  return (
    <span key={text} className={className} aria-label={text}>
      {chars.map((ch, idx) => (
        <span
          key={idx}
          className="stream-char"
          style={{ '--char-idx': Math.min(idx, 24) } as React.CSSProperties}
          aria-hidden="true"
        >
          {ch}
        </span>
      ))}
    </span>
  );
};

/**
 * 铁律 7：丝滑折叠组件 —— 免 JS 算高，纯 CSS Grid 0fr → 1fr 过渡
 */
export const SmoothCollapse: React.FC<{
  open: boolean;
  children: React.ReactNode;
}> = ({ open, children }) => (
  <div className="collapse-grid" data-open={open ? 'true' : 'false'}>
    <div className="collapse-inner">{children}</div>
  </div>
);

/**
 * 铁律 9：欠阻尼弹簧 (380/18) 驱动的开关控件
 */
export const SpringSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => {
  const x = useSpringValue(checked ? 14 : 0, SPRING_POP, checked ? 14 : 0);
  return (
    <label className="switch-row">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        className="switch-track"
        data-checked={checked ? 'true' : 'false'}
        onClick={() => onChange(!checked)}
      >
        <span
          className="switch-thumb"
          style={{ transform: `translate3d(${x.toFixed(2)}px, 0, 0)` }}
        />
      </button>
    </label>
  );
};

/**
 * 铁律 9 + 10：带欠阻尼 (380/18) 对勾微弹与 2.5s 自动淡出恢复的操作按钮
 */
export const FeedbackActionButton: React.FC<{
  onAction: () => void | Promise<void>;
  icon: React.ReactNode;
  label?: string;
  doneLabel?: string;
  className?: string;
  title?: string;
}> = ({ onAction, icon, label, doneLabel, className = 'btn-ghost', title }) => {
  const { isActive, isFading, popScale, trigger } = useAutoResetFeedback(2500);

  const handleClick = async () => {
    await onAction();
    trigger();
  };

  return (
    <button type="button" className={className} onClick={handleClick} title={title}>
      {isActive ? (
        <span
          className={`feedback-badge ${isFading ? 'fading' : ''}`}
          style={{ transform: `scale(${popScale.toFixed(3)})` }}
        >
          <IconCheck />
          {doneLabel !== undefined ? <span>{doneLabel}</span> : label ? <span>已复制</span> : null}
        </span>
      ) : (
        <>
          {icon}
          {label ? <span>{label}</span> : null}
        </>
      )}
    </button>
  );
};
