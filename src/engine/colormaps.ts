/**
 * 经典科研伪彩色映射 + 支持用户自定义 3 色节点渐变（Custom）
 * 纯线性插值，零依赖，适合 3D 曲面与 2D 热力图。
 */

export type ColormapName = 'parula' | 'viridis' | 'plasma' | 'coolwarm' | 'gray' | 'custom';

export const COLORMAP_OPTIONS: Array<{ id: ColormapName; label: string }> = [
  { id: 'parula', label: 'Parula' },
  { id: 'viridis', label: 'Viridis' },
  { id: 'plasma', label: 'Plasma' },
  { id: 'coolwarm', label: 'Coolwarm' },
  { id: 'gray', label: '灰度' },
  { id: 'custom', label: '自定义色图' },
];

type RGB = [number, number, number];

const STOPS: Record<Exclude<ColormapName, 'custom'>, RGB[]> = {
  parula: [
    [53, 42, 135],
    [20, 99, 214],
    [6, 156, 207],
    [55, 184, 157],
    [165, 190, 106],
    [248, 186, 67],
    [249, 251, 14],
  ],
  viridis: [
    [68, 1, 84],
    [72, 40, 120],
    [62, 74, 137],
    [49, 104, 142],
    [38, 130, 142],
    [53, 183, 121],
    [180, 222, 44],
    [253, 231, 37],
  ],
  plasma: [
    [13, 8, 135],
    [84, 2, 163],
    [139, 10, 165],
    [185, 50, 137],
    [219, 92, 104],
    [244, 136, 73],
    [254, 188, 43],
    [240, 249, 33],
  ],
  coolwarm: [
    [59, 76, 192],
    [103, 136, 238],
    [154, 186, 255],
    [221, 221, 221],
    [246, 165, 132],
    [221, 95, 75],
    [180, 4, 38],
  ],
  gray: [
    [28, 28, 30],
    [125, 125, 128],
    [238, 238, 240],
  ],
};

export function hexToRgb(hex: string): RGB {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [31, 119, 180];
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function resolveStops(name: ColormapName, customStops?: [string, string, string]): RGB[] {
  if (name === 'custom') {
    const stops = customStops ?? ['#1d3557', '#2a9d8f', '#f4a261'];
    return stops.map(hexToRgb);
  }
  return STOPS[name] ?? STOPS.parula;
}

export function sampleColormapRgb(
  name: ColormapName,
  tRaw: number,
  customStops?: [string, string, string]
): RGB {
  const t = Math.min(1, Math.max(0, Number.isFinite(tRaw) ? tRaw : 0));
  const list = resolveStops(name, customStops);
  const scaled = t * (list.length - 1);
  const idx = Math.min(list.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = list[idx];
  const b = list[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

export function sampleColormapCss(
  name: ColormapName,
  tRaw: number,
  shade = 1,
  customStops?: [string, string, string]
): string {
  const [r, g, b] = sampleColormapRgb(name, tRaw, customStops);
  const k = Math.min(1.12, Math.max(0.58, shade));
  return `rgb(${Math.min(255, Math.round(r * k))}, ${Math.min(255, Math.round(g * k))}, ${Math.min(255, Math.round(b * k))})`;
}

export function buildColormapLinearGradientSvg(
  id: string,
  name: ColormapName,
  customStops?: [string, string, string]
): string {
  const list = resolveStops(name, customStops);
  const stops = list
    .map(([r, g, b], i) => {
      const pct = ((1 - i / (list.length - 1)) * 100).toFixed(1);
      return `<stop offset="${pct}%" stop-color="rgb(${r},${g},${b})"/>`;
    })
    .reverse()
    .join('');
  return `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient>`;
}
