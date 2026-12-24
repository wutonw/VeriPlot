import type { ExportPresetId } from '../types';
import { resolveExportSize } from './plotLayout';

type Options = {
  width: number | null;
  height: number | null;
  scale: number | null;
  widthMm?: number | null;
  dpi?: number | null;
  format: 'png' | 'svg' | 'tiff';
};

export function printLayout(preset: ExportPresetId = 'standard', job: Options) {
  const base = resolveExportSize(preset);
  const width = job.width ?? base.width;
  const height = job.height ?? base.height;
  const ieee = preset === 'ieee-single' || preset === 'ieee-double';
  const target = job.widthMm ?? (ieee && job.width == null ? base.width * 25.4 / 300 : null);
  const autoScale = target != null && (job.dpi != null || job.widthMm != null);
  const scale = job.scale ?? (autoScale ? target * (job.dpi ?? 300) / (25.4 * width) : 2.5);
  if (!(scale >= 0.5 - 1e-9 && scale <= 4 + 1e-9)) {
    throw new Error('目标印刷尺寸超出 0.5–4 倍画布范围，请同比调整 width 和 height，或修改 dpi');
  }
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  const dpi = job.dpi ?? (job.widthMm != null ? 300 : ieee ? 300 * scale : job.format === 'tiff' ? 300 : null);
  const widthMm = dpi ? 25.4 * pixelWidth / dpi : null;
  const heightMm = dpi ? 25.4 * pixelHeight / dpi : null;
  return { preset, width, height, scale, dpi,
    widthMm: job.format === 'svg' && job.widthMm ? job.widthMm : widthMm,
    heightMm: job.format === 'svg' && job.widthMm ? job.widthMm * height / width : heightMm,
    ...(job.format !== 'svg' ? { pixelWidth, pixelHeight } : {}) };
}

export function sizeSvg(svg: string, layout: ReturnType<typeof printLayout>) {
  if (!layout.widthMm || !layout.heightMm) return svg;
  const w = layout.widthMm.toFixed(5);
  const h = layout.heightMm.toFixed(5);
  return svg.replace(/^<svg\b[^>]*>/, (root) =>
    root.replace(/ width="[^"]*"/, ' width="' + w + 'mm"')
        .replace(/ height="[^"]*"/, ' height="' + h + 'mm"'));
}

// Set PNG pHYs without resampling or re-encoding any image data.
export async function pngDensity(blob: Blob, dpi: number): Promise<Blob> {
  const buf = await blob.arrayBuffer();
  const view = new DataView(buf);
  const chunk = new Uint8Array(21);
  const data = new DataView(chunk.buffer);
  const ppm = Math.round(dpi / 0.0254);
  data.setUint32(0, 9);
  data.setUint32(4, 0x70485973); // pHYs
  data.setUint32(8, ppm);
  data.setUint32(12, ppm);
  chunk[16] = 1;
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, 17)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  data.setUint32(17, ~crc);
  let pos = 8;
  while (pos + 12 <= view.byteLength) {
    const kind = view.getUint32(pos + 4);
    const next = pos + 12 + view.getUint32(pos);
    if (next > view.byteLength) break;
    if (kind === 0x70485973 || kind === 0x49444154) {
      return new Blob([blob.slice(0, pos), chunk, blob.slice(kind === 0x70485973 ? next : pos)], { type: 'image/png' });
    }
    pos = next;
  }
  throw new Error('PNG 数据块不完整，无法写入分辨率信息');
}
