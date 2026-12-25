import { blobToBase64 } from '../engine/bridge';
import { VERIPLOT_API_V1_SCHEMA, type VeriPlotApiDocV1 } from './schema';

export type CameraPreset3D = 'iso' | 'xy' | 'xz' | 'yz' | 'reset';

export interface VeriPlotRuntimeAPI {
  version: string;
  getSchema: () => typeof VERIPLOT_API_V1_SCHEMA;
  getDocument: () => VeriPlotApiDocV1;
  loadDocument: (doc: unknown) => { ok: boolean; warnings: string[]; error?: string };
  setCamera3D: (opts: {
    azimuth?: number;
    elevation?: number;
    zoom?: number;
    preset?: CameraPreset3D;
  }) => void;
  exportSvg: (opts?: { width?: number; height?: number }) => string;
  exportPngBase64: (opts?: { width?: number; height?: number; scale?: number }) => Promise<string>;
}

declare global {
  interface Window {
    VeriPlotAPI?: VeriPlotRuntimeAPI;
  }
}

export interface RuntimeHooks {
  getDocument: () => VeriPlotApiDocV1;
  loadDocument: (doc: unknown) => { ok: boolean; warnings: string[]; error?: string };
  setCamera3D: (opts: {
    azimuth?: number;
    elevation?: number;
    zoom?: number;
    preset?: CameraPreset3D;
  }) => void;
  exportSvg: (width: number, height: number) => string;
  exportPngBlob: (width: number, height: number, scale: number) => Promise<Blob>;
}

export function attachVeriPlotAPI(hooks: RuntimeHooks): () => void {
  const api: VeriPlotRuntimeAPI = {
    version: '1.0.0',
    getSchema: () => VERIPLOT_API_V1_SCHEMA,
    getDocument: () => hooks.getDocument(),
    loadDocument: (doc) => hooks.loadDocument(doc),
    setCamera3D: (opts) => hooks.setCamera3D(opts),
    exportSvg: (opts) => hooks.exportSvg(opts?.width ?? 1200, opts?.height ?? 800),
    exportPngBase64: async (opts) => {
      const blob = await hooks.exportPngBlob(
        opts?.width ?? 1200,
        opts?.height ?? 800,
        opts?.scale ?? 2.5
      );
      return blobToBase64(blob);
    },
  };
  window.VeriPlotAPI = api;
  return () => {
    if (window.VeriPlotAPI === api) {
      delete window.VeriPlotAPI;
    }
  };
}
