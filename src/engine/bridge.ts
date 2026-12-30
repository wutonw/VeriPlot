import type { CurveSeries, FitComputation, PlotConfig } from '../types';
import { computeCurveSync, parseSingleConstant } from './math';

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__?.invoke);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return window.__TAURI_INTERNALS__!.invoke<T>(cmd, args);
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = String(reader.result ?? '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('无法编码二进制数据'));
    reader.readAsDataURL(blob);
  });
}

export async function desktopSaveRaster(
  defaultName: string,
  blob: Blob,
  tiff: boolean,
  grayscale: boolean,
  locale: 'zh' | 'en' = 'zh'
): Promise<string | null> {
  const b64 = await blobToBase64(blob);
  return tauriInvoke<string | null>('save_png_dialog', {
    defaultName,
    contentBase64: b64,
    tiff,
    grayscale,
    locale,
  });
}

export async function desktopSaveText(
  defaultName: string,
  filterName: string,
  extension: string,
  content: string,
  locale: 'zh' | 'en' = 'zh'
): Promise<string | null> {
  return tauriInvoke<string | null>('save_text_dialog', {
    defaultName,
    filterName,
    extension,
    content,
    locale,
  });
}

export async function desktopOpenProject(locale: 'zh' | 'en' = 'zh'): Promise<{ filename: string; content: string } | null> {
  return tauriInvoke<{ filename: string; content: string } | null>('open_project_dialog', { locale });
}

export async function desktopOpenCsv(locale: 'zh' | 'en' = 'zh'): Promise<{ filename: string; content: string } | null> {
  return tauriInvoke<{ filename: string; content: string } | null>('open_csv_dialog', { locale });
}

export async function desktopCopyPng(blob: Blob): Promise<void> {
  const b64 = await blobToBase64(blob);
  await tauriInvoke<void>('copy_png_clipboard', { contentBase64: b64 });
}

export async function desktopListFonts(): Promise<string[]> {
  if (!isTauriDesktop()) return [];
  try {
    return await tauriInvoke<string[]>('list_fonts');
  } catch {
    return [];
  }
}

export async function desktopLoadState(): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await tauriInvoke<string | null>('load_desktop_state');
  } catch {
    return null;
  }
}

export async function desktopSaveState(content: string): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await tauriInvoke<void>('save_desktop_state', { content });
  } catch {
    // 忽略后台写入异常
  }
}

export interface BatchRenderItem {
  index: number;
  label: string;
  content: string;
  format: 'png' | 'svg' | 'tiff' | 'pdf';
  width: number | null;
  height: number | null;
  scale: number | null;
  widthMm?: number | null;
  dpi?: number | null;
  grayscale?: boolean;
  wantReport?: boolean;
  strict?: boolean;
}

export interface StartupTask {
  mode: 'open' | 'render' | 'batch';
  filename: string;
  content: string;
  renderJob?: {
    format: 'png' | 'svg' | 'tiff' | 'pdf';
    width: number | null;
    height: number | null;
    scale: number | null;
    widthMm?: number | null;
    dpi?: number | null;
    grayscale?: boolean;
    wantReport?: boolean;
    strict?: boolean;
  };
  batchItems?: BatchRenderItem[];
}

export interface WatchedFileUpdate {
  filename: string;
  content: string;
}

export async function desktopGetStartupTask(): Promise<StartupTask | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await tauriInvoke<StartupTask | null>('get_startup_task');
  } catch {
    return null;
  }
}

export async function desktopPollWatchedFile(): Promise<WatchedFileUpdate | null> {
  if (!isTauriDesktop()) return null;
  try {
    return await tauriInvoke<WatchedFileUpdate | null>('poll_watched_file');
  } catch {
    return null;
  }
}

export async function desktopCompleteRenderTask(
  isBinaryBase64: boolean,
  payload: string,
  reportJson?: string | null,
  exitCode?: number,
  grayscale = false
): Promise<void> {
  await tauriInvoke<void>('complete_render_task', {
    isBinaryBase64,
    grayscale,
    payload,
    reportJson: reportJson ?? null,
    exitCode: exitCode ?? 0,
  });
}

export async function desktopWriteBatchItem(
  index: number,
  isBinaryBase64: boolean,
  payload: string,
  reportJson?: string | null,
  grayscale = false
): Promise<void> {
  await tauriInvoke<void>('write_batch_item', {
    index,
    isBinaryBase64,
    grayscale,
    payload,
    reportJson: reportJson ?? null,
  });
}

export async function desktopFinishBatchTask(exitCode?: number): Promise<void> {
  await tauriInvoke<void>('finish_batch_task', { exitCode: exitCode ?? 0 });
}

export async function desktopFailRenderTask(message: string): Promise<void> {
  try {
    await tauriInvoke<void>('fail_render_task', { message });
  } catch {
    // 忽略退出异常
  }
}

/**
 * 统一拟合桥接：
 * 桌面端通过 Rust 原生引擎校验与计算，预览模式使用零延迟同构引擎
 */
export async function computeCurveWithRustBridge(
  curve: CurveSeries,
  config: PlotConfig
): Promise<FitComputation> {
  const local = computeCurveSync(curve, config);
  if (!isTauriDesktop() || local.parseError || local.x.length < 2) {
    return local;
  }
  if (curve.fitType === 'line' || curve.fitType === 'scatter') {
    return local;
  }

  try {
    const rustRes = await tauriInvoke<{
      fitX: number[];
      fitY: number[];
      residuals: number[];
      formulaPlain: string;
      formulaLatex: string;
      r2: number | null;
      rmse: number | null;
      paramsSummary: string;
      warning: string | null;
    }>('fit_curve', {
      req: {
        x: local.x,
        y: local.y,
        excludedIndices: curve.excludedIndices,
        fitType: curve.fitType,
        degree: curve.degree,
        extendLeft: Math.max(0, parseSingleConstant(curve.extendLeft, 0)),
        extendRight: Math.max(0, parseSingleConstant(curve.extendRight, 0)),
        logX: config.coordMode === 'log-x' || config.coordMode === 'log-xy',
        polar: config.coordMode === 'polar',
        samples: 240,
      },
    });
    return {
      ...local,
      ...rustRes,
    };
  } catch {
    return local;
  }
}
