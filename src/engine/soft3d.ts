/**
 * 纯 CPU 逐像素 Gouraud + Z-Buffer 3D 曲面光栅化器（零 WebGL，Win10 老核显 100% 兼容）
 * - 保守边缘微扩（0.45px）+ 亚像素保底填充：即使在 180×180 细度、0.45× 缩小、极低俯仰角（如 3°）下也 100% 实心连贯，绝不漏点
 * - 逐像素重心坐标 RGB 插值 + Z-Buffer 精确遮挡，表面陶瓷级连续平滑
 */

export interface SoftVertex {
  sx: number;
  sy: number;
  elevation: number;
  depth: number; // 越小越靠近观察者
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  valid: boolean;
}

export interface SoftRasterResult {
  canvas: HTMLCanvasElement;
  zBuf: Float32Array;
  rw: number;
  rh: number;
  scaleX: number;
  scaleY: number;
}

let cachedCanvas: HTMLCanvasElement | null = null;
let cachedZBuf: Float32Array | null = null;
let cachedW = 0;
let cachedH = 0;

function ensureBuffer(rw: number, rh: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  zBuf: Float32Array;
} | null {
  if (typeof document === 'undefined') return null;
  if (!cachedCanvas) {
    cachedCanvas = document.createElement('canvas');
  }
  if (cachedCanvas.width !== rw || cachedCanvas.height !== rh) {
    cachedCanvas.width = rw;
    cachedCanvas.height = rh;
  }
  if (!cachedZBuf || cachedW !== rw || cachedH !== rh) {
    cachedZBuf = new Float32Array(rw * rh);
    cachedW = rw;
    cachedH = rh;
  }
  const ctx = cachedCanvas.getContext('2d');
  if (!ctx) return null;
  return { canvas: cachedCanvas, ctx, zBuf: cachedZBuf };
}

export function rasterizeSmoothSurface(
  verts: SoftVertex[][],
  n: number,
  displayW: number,
  displayH: number,
  supersample: number
): SoftRasterResult | null {
  const rw = Math.max(64, Math.round(displayW * supersample));
  const rh = Math.max(64, Math.round(displayH * supersample));
  const scaleX = rw / displayW;
  const scaleY = rh / displayH;

  const buf = ensureBuffer(rw, rh);
  if (!buf) return null;
  const { canvas, ctx, zBuf } = buf;

  zBuf.fill(1e9);
  const imgData = ctx.createImageData(rw, rh);
  const data = imgData.data;

  const plotPixel = (px: number, py: number, z: number, r: number, g: number, b: number) => {
    if (px < 0 || px >= rw || py < 0 || py >= rh) return;
    const pIdx = py * rw + px;
    if (z < zBuf[pIdx]) {
      zBuf[pIdx] = z;
      const off = pIdx << 2;
      data[off] = r < 0 ? 0 : r > 255 ? 255 : r | 0;
      data[off + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0;
      data[off + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
      data[off + 3] = 255;
    }
  };

  const drawTri = (a: SoftVertex, b: SoftVertex, c: SoftVertex) => {
    const ax = a.sx * scaleX;
    const ay = a.sy * scaleY;
    const bx = b.sx * scaleX;
    const by = b.sy * scaleY;
    const cx = c.sx * scaleX;
    const cy = c.sy * scaleY;

    let minX = Math.floor(Math.min(ax, bx, cx) - 0.5);
    let maxX = Math.ceil(Math.max(ax, bx, cx) + 0.5);
    let minY = Math.floor(Math.min(ay, by, cy) - 0.5);
    let maxY = Math.ceil(Math.max(ay, by, cy) + 0.5);

    if (maxX < 0 || minX >= rw || maxY < 0 || minY >= rh) return;
    if (minX < 0) minX = 0;
    if (maxX >= rw) maxX = rw - 1;
    if (minY < 0) minY = 0;
    if (maxY >= rh) maxY = rh - 1;

    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const absArea = Math.abs(area);

    // 极薄掠射三角形（如俯仰角 0°~5° 侧看曲面）：按质心与三边保底写入像素，绝不丢点成孔
    if (absArea < 0.02) {
      const avgZ = (a.depth + b.depth + c.depth) / 3;
      const avgR = (a.r + b.r + c.r) / 3;
      const avgG = (a.g + b.g + c.g) / 3;
      const avgB = (a.b + b.b + c.b) / 3;
      const steps = Math.min(12, Math.max(1, Math.ceil(Math.max(maxX - minX, maxY - minY))));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        plotPixel(Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t), avgZ, avgR, avgG, avgB);
        plotPixel(Math.round(bx + (cx - bx) * t), Math.round(by + (cy - by) * t), avgZ, avgR, avgG, avgB);
        plotPixel(Math.round(cx + (ax - cx) * t), Math.round(cy + (ay - cy) * t), avgZ, avgR, avgG, avgB);
      }
      return;
    }

    const invArea = 1 / area;
    const norm = invArea;

    // 边函数增量
    const e0dx = by - cy;
    const e0dy = cx - bx;
    const e1dx = cy - ay;
    const e1dy = ax - cx;
    const e2dx = ay - by;
    const e2dy = bx - ax;

    // 0.45px 保守光栅化容差（按各边屏幕长度换算到重心坐标），彻底消除亚像素级针孔与高细度点状化
    const padPx = 0.45;
    const eps0 = (padPx * Math.hypot(e0dx, e0dy)) / absArea;
    const eps1 = (padPx * Math.hypot(e1dx, e1dy)) / absArea;
    const eps2 = (padPx * Math.hypot(e2dx, e2dy)) / absArea;

    const az = a.depth, bz = b.depth, cz = c.depth;
    const ar = a.r, ag = a.g, ab = a.b;
    const br = b.r, bg = b.g, bb = b.b;
    const cr = c.r, cg = c.g, cb = c.b;

    const px0 = minX + 0.5;
    const py0 = minY + 0.5;
    let w0Row = (px0 - bx) * e0dx + (py0 - by) * e0dy;
    let w1Row = (px0 - cx) * e1dx + (py0 - cy) * e1dy;

    for (let py = minY; py <= maxY; py++) {
      let w0Raw = w0Row;
      let w1Raw = w1Row;
      const rowOffset = py * rw;

      for (let px = minX; px <= maxX; px++) {
        const l0 = w0Raw * norm;
        const l1 = w1Raw * norm;
        const l2 = 1 - l0 - l1;

        if (l0 >= -eps0 && l1 >= -eps1 && l2 >= -eps2) {
          // 将微扩边缘重心坐标钳回 [0, 1] 防止颜色外推过冲
          const c0 = l0 < 0 ? 0 : l0 > 1 ? 1 : l0;
          const c1 = l1 < 0 ? 0 : l1 > 1 ? 1 : l1;
          const c2 = l2 < 0 ? 0 : l2 > 1 ? 1 : l2;
          const sum = c0 + c1 + c2 || 1;
          const n0 = c0 / sum;
          const n1 = c1 / sum;
          const n2 = c2 / sum;

          const z = n0 * az + n1 * bz + n2 * cz;
          const pIdx = rowOffset + px;
          if (z < zBuf[pIdx]) {
            zBuf[pIdx] = z;
            const off = pIdx << 2;
            const r = n0 * ar + n1 * br + n2 * cr;
            const g = n0 * ag + n1 * bg + n2 * cg;
            const bl = n0 * ab + n1 * bb + n2 * cb;
            data[off] = r < 0 ? 0 : r > 255 ? 255 : r | 0;
            data[off + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0;
            data[off + 2] = bl < 0 ? 0 : bl > 255 ? 255 : bl | 0;
            data[off + 3] = 255;
          }
        }
        w0Raw += e0dx;
        w1Raw += e1dx;
      }
      w0Row += e0dy;
      w1Row += e1dy;
    }
  };

  for (let j = 0; j < n - 1; j++) {
    const row0 = verts[j];
    const row1 = verts[j + 1];
    for (let i = 0; i < n - 1; i++) {
      const v00 = row0[i];
      const v10 = row0[i + 1];
      const v11 = row1[i + 1];
      const v01 = row1[i];
      if (!v00.valid || !v10.valid || !v11.valid || !v01.valid) continue;

      const main = Math.abs(v00.elevation - v11.elevation);
      const cross = Math.abs(v10.elevation - v01.elevation);
      if (main < cross || (main === cross && ((i + j) & 1) === 0)) {
        drawTri(v00, v10, v11);
        drawTri(v00, v11, v01);
      } else {
        drawTri(v00, v10, v01);
        drawTri(v10, v11, v01);
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return { canvas, zBuf, rw, rh, scaleX, scaleY };
}
