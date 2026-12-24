import React from 'react';

interface IconProps {
  className?: string;
  size?: number;
}

const baseProps = (size?: number, className?: string) => ({
  className: `inline-icon ${className ?? ''}`.trim(),
  style: size ? { width: size, height: size } : undefined,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.85,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
});

export const IconPlus: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
  </svg>
);

export const IconCopy: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M5 12.5l4.5 4.5L19 7.5" strokeWidth={2.2} />
  </svg>
);

export const IconChevronDown: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);

export const IconSun: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
  </svg>
);

export const IconMoon: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
  </svg>
);

export const IconEye: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
    <circle cx="12" cy="12" r="2.6" />
  </svg>
);

export const IconEyeOff: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.4 3.4M9.9 5.2A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.1 4.1M6.6 6.6A17.7 17.7 0 0 0 2 12s3.5 7 10 7c1.6 0 3-.4 4.2-1" />
  </svg>
);

export const IconGrip: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const IconDownload: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16" />
  </svg>
);

export const IconImage: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <circle cx="8.5" cy="9.5" r="1.5" />
    <path d="M21 15l-5-4.5L6 20" />
  </svg>
);

export const IconUndo: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4 9h10a5 5 0 1 1 0 10H11" />
    <path d="M8 5L4 9l4 4" />
  </svg>
);

export const IconReset: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

export const IconSliders: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4" />
  </svg>
);

export const IconSpark: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
  </svg>
);

export const IconTable: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 10h18M9 4v16" />
  </svg>
);

export const IconAlert: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16.5h.01" />
  </svg>
);

export const IconResiduals: React.FC<IconProps> = ({ size, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 12h18" strokeDasharray="3 3" />
    <path d="M7 12V7M12 12v5M17 12V8.5" />
    <circle cx="7" cy="6.5" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="12" cy="17.5" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="17" cy="8" r="1.3" fill="currentColor" stroke="none" />
  </svg>
);
