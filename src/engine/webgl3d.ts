/**
 * 零依赖原生 WebGL1 逐像素 Blinn-Phong 3D 曲面渲染引擎（约 10KB，无 Three.js 膨胀）
 * - Edge WebView2 / Win10 老核显走 ANGLE D3D11 + 自动 Microsoft WARP 软件兜底
 * - 逐像素法线插值 + 逐像素 256×1 Colormap 纹理采样：彻底消除块感、点状与模糊贴图感
 * - 硬件 Z-Buffer + MSAA 抗锯齿 + 1:1 DPR 合成：预览与 300 DPI PNG 导出画质一致
 * - 网格 VBO/IBO 按表达式与定义域缓存：拖拽旋转时零重新采样，丝滑流畅
 * - 支持片元着色器 fwidth 抗锯齿等参网格线与曲面三维等高线叠加
 */

import { type ColormapName, sampleColormapRgb } from './colormaps';
import type { Camera3D } from './camera3d';

export interface WebGLSurfaceParams {
  renderW: number;
  renderH: number;
  meshKey: string;
  n: number;
  zs: number[][];
  zMin: number;
  zMax: number;
  worldHalf: number;
  zHalf: number;
  colormap: ColormapName;
  customColormap?: [string, string, string];
  camera: Camera3D;
  showWireframe: boolean;
  showSurfaceContours: boolean;
  contourLevels: number;
  shading?: 'smooth' | 'matte';
}

const VERT_SRC = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute float aT;
attribute vec2 aUV;

uniform mat4 uMvp;

varying vec3 vNormal;
varying float vT;
varying vec2 vUV;

void main() {
  vNormal = aNormal;
  vT = aT;
  vUV = aUV;
  gl_Position = uMvp * vec4(aPos, 1.0);
}
`;

function buildFragSrc(hasDeriv: boolean): string {
  return `
${hasDeriv ? '#extension GL_OES_standard_derivatives : enable' : ''}
precision mediump float;

uniform sampler2D uColormap;
uniform vec3 uLightDir1;
uniform vec3 uLightDir2;
uniform vec3 uEyeDir;
uniform float uShowWire;
uniform float uGridLines;
uniform float uShowIso;
uniform float uContourLevels;
uniform float uSpecularStrength;

varying vec3 vNormal;
varying float vT;
varying vec2 vUV;

float gridMask(vec2 coord) {
  vec2 g = abs(fract(coord - 0.5) - 0.5);
  ${
    hasDeriv
      ? 'vec2 fw = max(fwidth(coord), vec2(1e-4)); vec2 line = 1.0 - smoothstep(vec2(0.0), fw * 1.15, g);'
      : 'vec2 line = 1.0 - smoothstep(vec2(0.0), vec2(0.032), g);'
  }
  return max(line.x, line.y);
}

float isoMask(float value) {
  float g = abs(fract(value - 0.5) - 0.5);
  ${
    hasDeriv
      ? 'float fw = max(fwidth(value), 1e-4); return 1.0 - smoothstep(0.0, fw * 1.35, g);'
      : 'return 1.0 - smoothstep(0.0, 0.045, g);'
  }
}

void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) {
    N = -N;
  }

  float t = clamp(vT, 0.0, 1.0);
  vec3 base = texture2D(uColormap, vec2(t, 0.5)).rgb;

  // 科研级温润双光源 Blinn-Phong（保留色图本色，避免强光漂白）
  float diff1 = max(dot(N, normalize(uLightDir1)), 0.0);
  float diff2 = max(dot(N, normalize(uLightDir2)), 0.0);
  float ambient = 0.56;
  // 对接近白色的低饱和区（如 coolwarm 中段）叠加轻微灰阴影，防止在白底画布上隐形
  float lum = dot(base, vec3(0.299, 0.587, 0.114));
  float softShade = mix(1.0, 0.94, smoothstep(0.75, 0.96, lum) * (1.0 - diff1 * 0.65));
  float lighting = (ambient + 0.36 * diff1 + 0.12 * diff2) * softShade;

  vec3 H = normalize(normalize(uLightDir1) + normalize(uEyeDir));
  float spec = pow(max(dot(N, H), 0.0), 34.0) * uSpecularStrength;

  vec3 color = base * lighting + vec3(spec);

  // 可选等参网格线
  if (uShowWire > 0.5) {
    float wm = gridMask(vUV * uGridLines);
    color = mix(color, vec3(0.10, 0.11, 0.14), wm * 0.28);
  }

  // 可选曲面三维等高线
  if (uShowIso > 0.5) {
    float im = isoMask(t * max(2.0, uContourLevels));
    // 跳过极值边界以免产生伪边线
    float fade = smoothstep(0.015, 0.05, t) * (1.0 - smoothstep(0.95, 0.985, t));
    color = mix(color, vec3(0.08, 0.09, 0.12), im * fade * 0.52);
  }

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
}

class SharedWebGLRenderer {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  hasDeriv: boolean;
  hasUint32: boolean;
  maxSize: number;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  cmapTex: WebGLTexture;
  indexCount = 0;
  indexType: number;
  meshKey = '';
  cmapKey = '';
  contextLost = false;

  locPos: number;
  locNormal: number;
  locT: number;
  locUV: number;
  uMvp: WebGLUniformLocation | null;
  uColormap: WebGLUniformLocation | null;
  uLightDir1: WebGLUniformLocation | null;
  uLightDir2: WebGLUniformLocation | null;
  uEyeDir: WebGLUniformLocation | null;
  uShowWire: WebGLUniformLocation | null;
  uGridLines: WebGLUniformLocation | null;
  uShowIso: WebGLUniformLocation | null;
  uContourLevels: WebGLUniformLocation | null;
  uSpecularStrength: WebGLUniformLocation | null;

  constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.canvas = canvas;
    this.gl = gl;

    this.hasDeriv = Boolean(gl.getExtension('OES_standard_derivatives'));
    const uintExt = gl.getExtension('OES_element_index_uint');
    this.hasUint32 = Boolean(uintExt);
    this.indexType = this.hasUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    const maxRb = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 2048;
    const maxVp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const vpLimit = Array.isArray(maxVp) || maxVp instanceof Int32Array ? Math.min(maxVp[0], maxVp[1]) : 2048;
    this.maxSize = Math.min(3600, maxRb, vpLimit);

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, buildFragSrc(this.hasDeriv));
    const prog = gl.createProgram();
    if (!prog) throw new Error('WebGL createProgram failed');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'link error';
      gl.deleteProgram(prog);
      throw new Error(`WebGL program link failed: ${log}`);
    }
    this.program = prog;
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    const tex = gl.createTexture();
    if (!vbo || !ibo || !tex) throw new Error('WebGL buffer/texture creation failed');
    this.vbo = vbo;
    this.ibo = ibo;
    this.cmapTex = tex;

    this.locPos = gl.getAttribLocation(prog, 'aPos');
    this.locNormal = gl.getAttribLocation(prog, 'aNormal');
    this.locT = gl.getAttribLocation(prog, 'aT');
    this.locUV = gl.getAttribLocation(prog, 'aUV');

    this.uMvp = gl.getUniformLocation(prog, 'uMvp');
    this.uColormap = gl.getUniformLocation(prog, 'uColormap');
    this.uLightDir1 = gl.getUniformLocation(prog, 'uLightDir1');
    this.uLightDir2 = gl.getUniformLocation(prog, 'uLightDir2');
    this.uEyeDir = gl.getUniformLocation(prog, 'uEyeDir');
    this.uShowWire = gl.getUniformLocation(prog, 'uShowWire');
    this.uGridLines = gl.getUniformLocation(prog, 'uGridLines');
    this.uShowIso = gl.getUniformLocation(prog, 'uShowIso');
    this.uContourLevels = gl.getUniformLocation(prog, 'uContourLevels');
    this.uSpecularStrength = gl.getUniformLocation(prog, 'uSpecularStrength');

    gl.bindTexture(gl.TEXTURE_2D, this.cmapTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
    });
  }

  updateColormap(colormap: ColormapName, customColormap?: [string, string, string]) {
    const key = colormap === 'custom' ? `custom:${(customColormap ?? []).join(',')}` : colormap;
    if (key === this.cmapKey) return;
    this.cmapKey = key;

    const width = 256;
    const pixels = new Uint8Array(width * 4);
    for (let i = 0; i < width; i++) {
      const t = i / (width - 1);
      const [r, g, b] = sampleColormapRgb(colormap, t, customColormap);
      const off = i * 4;
      pixels[off] = r;
      pixels[off + 1] = g;
      pixels[off + 2] = b;
      pixels[off + 3] = 255;
    }

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.cmapTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  }

  updateMesh(
    meshKey: string,
    n: number,
    zs: number[][],
    zMin: number,
    zMax: number,
    worldHalf: number,
    zHalf: number
  ) {
    if (meshKey === this.meshKey && this.indexCount > 0) return;
    this.meshKey = meshKey;

    const gl = this.gl;
    const zSpan = zMax - zMin || 1;
    const step = (2 * worldHalf) / (n - 1);
    const invZSpan = (2 * zHalf) / zSpan;

    // 每顶点 9 个 float: pos(3) + normal(3) + t(1) + uv(2)
    const stride = 9;
    const verts = new Float32Array(n * n * stride);
    const valid = new Uint8Array(n * n);

    for (let j = 0; j < n; j++) {
      const ny = -worldHalf + step * j;
      const v = j / (n - 1);
      for (let i = 0; i < n; i++) {
        const idx = j * n + i;
        const zv = zs[j][i];
        const off = idx * stride;
        const nx = -worldHalf + step * i;
        const u = i / (n - 1);
        if (!Number.isFinite(zv)) {
          verts[off] = nx;
          verts[off + 1] = ny;
          verts[off + 2] = 0;
          verts[off + 5] = 1;
          valid[idx] = 0;
          continue;
        }
        valid[idx] = 1;
        const t = (zv - zMin) / zSpan;
        const nz = -zHalf + t * (2 * zHalf);

        // 在归一化世界坐标下用中心差分（边界单侧差分）求精确表面法线
        const im = i > 0 && Number.isFinite(zs[j][i - 1]) ? i - 1 : i;
        const ip = i < n - 1 && Number.isFinite(zs[j][i + 1]) ? i + 1 : i;
        const jm = j > 0 && Number.isFinite(zs[j - 1][i]) ? j - 1 : j;
        const jp = j < n - 1 && Number.isFinite(zs[j + 1][i]) ? j + 1 : j;

        const dzdx = ip > im ? ((zs[j][ip] - zs[j][im]) * invZSpan) / ((ip - im) * step) : 0;
        const dzdy = jp > jm ? ((zs[jp][i] - zs[jm][i]) * invZSpan) / ((jp - jm) * step) : 0;

        // N = normalize(cross((1,0,dzdx), (0,1,dzdy))) = normalize(-dzdx, -dzdy, 1)
        const nLen = Math.hypot(dzdx, dzdy, 1) || 1;
        verts[off] = nx;
        verts[off + 1] = ny;
        verts[off + 2] = nz;
        verts[off + 3] = -dzdx / nLen;
        verts[off + 4] = -dzdy / nLen;
        verts[off + 5] = 1 / nLen;
        verts[off + 6] = t;
        verts[off + 7] = u;
        verts[off + 8] = v;
      }
    }

    const maxIndices = (n - 1) * (n - 1) * 6;
    const rawIndices = this.hasUint32 ? new Uint32Array(maxIndices) : new Uint16Array(maxIndices);
    let ptr = 0;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const i00 = j * n + i;
        const i10 = i00 + 1;
        const i01 = i00 + n;
        const i11 = i01 + 1;
        if (!valid[i00] || !valid[i10] || !valid[i01] || !valid[i11]) continue;

        // Shorter 3D diagonal on a square grid reduces steep, elongated facets.
        const main = Math.abs(zs[j][i] - zs[j+1][i+1]);
        const cross = Math.abs(zs[j][i+1] - zs[j+1][i]);
        if (main < cross || (main === cross && ((i + j) & 1) === 0)) {
          rawIndices[ptr++] = i00;
          rawIndices[ptr++] = i10;
          rawIndices[ptr++] = i11;
          rawIndices[ptr++] = i00;
          rawIndices[ptr++] = i11;
          rawIndices[ptr++] = i01;
        } else {
          rawIndices[ptr++] = i00;
          rawIndices[ptr++] = i10;
          rawIndices[ptr++] = i01;
          rawIndices[ptr++] = i10;
          rawIndices[ptr++] = i11;
          rawIndices[ptr++] = i01;
        }
      }
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, rawIndices.subarray(0, ptr), gl.STATIC_DRAW);
    this.indexCount = ptr;
  }

  render(params: WebGLSurfaceParams): HTMLCanvasElement | null {
    if (this.contextLost) return null;
    const rw = Math.max(64, Math.min(this.maxSize, Math.round(params.renderW)));
    const rh = Math.max(64, Math.min(this.maxSize, Math.round(params.renderH)));
    if (this.canvas.width !== rw || this.canvas.height !== rh) {
      this.canvas.width = rw;
      this.canvas.height = rh;
    }

    this.updateColormap(params.colormap, params.customColormap);
    this.updateMesh(
      params.meshKey,
      params.n,
      params.zs,
      params.zMin,
      params.zMax,
      params.worldHalf,
      params.zHalf
    );
    if (this.indexCount === 0) return null;

    const gl = this.gl;
    gl.viewport(0, 0, rw, rh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(this.program);

    const strideBytes = 9 * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(this.locPos);
    gl.vertexAttribPointer(this.locPos, 3, gl.FLOAT, false, strideBytes, 0);
    gl.enableVertexAttribArray(this.locNormal);
    gl.vertexAttribPointer(this.locNormal, 3, gl.FLOAT, false, strideBytes, 12);
    gl.enableVertexAttribArray(this.locT);
    gl.vertexAttribPointer(this.locT, 1, gl.FLOAT, false, strideBytes, 24);
    gl.enableVertexAttribArray(this.locUV);
    gl.vertexAttribPointer(this.locUV, 2, gl.FLOAT, false, strideBytes, 28);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.cmapTex);
    gl.uniform1i(this.uColormap, 0);

    gl.uniformMatrix4fv(this.uMvp, false, params.camera.mvp);

    // 随相机右上方柔和主光（类似 MATLAB camlight('headlight')）+ 侧下方补光
    const { eyeDir, right, up } = params.camera;
    const lx1 = eyeDir[0] + right[0] * 0.52 + up[0] * 0.62;
    const ly1 = eyeDir[1] + right[1] * 0.52 + up[1] * 0.62;
    const lz1 = eyeDir[2] + right[2] * 0.52 + up[2] * 0.62;
    const lLen1 = Math.hypot(lx1, ly1, lz1) || 1;
    gl.uniform3f(this.uLightDir1, lx1 / lLen1, ly1 / lLen1, lz1 / lLen1);

    const lx2 = -right[0] * 0.7 - up[0] * 0.3 + eyeDir[0] * 0.2;
    const ly2 = -right[1] * 0.7 - up[1] * 0.3 + eyeDir[1] * 0.2;
    const lz2 = -right[2] * 0.7 - up[2] * 0.3 + eyeDir[2] * 0.2;
    const lLen2 = Math.hypot(lx2, ly2, lz2) || 1;
    gl.uniform3f(this.uLightDir2, lx2 / lLen2, ly2 / lLen2, lz2 / lLen2);

    gl.uniform3f(this.uEyeDir, eyeDir[0], eyeDir[1], eyeDir[2]);
    gl.uniform1f(this.uShowWire, params.showWireframe ? 1.0 : 0.0);
    gl.uniform1f(this.uGridLines, this.fullBleedLines(params.n));
    gl.uniform1f(this.uShowIso, params.showSurfaceContours ? 1.0 : 0.0);
    gl.uniform1f(this.uContourLevels, Math.max(4, Math.min(24, params.contourLevels || 10)));
    gl.uniform1f(this.uSpecularStrength, params.shading === 'matte' ? 0.04 : 0.14);

    gl.drawElements(gl.TRIANGLES, this.indexCount, this.indexType, 0);
    return this.canvas;
  }

  private fullBleedLines(n: number): number {
    return Math.min(24, Math.max(12, Math.round(n / 6)));
  }
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error('WebGL createShader failed');
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || 'compile error';
    gl.deleteShader(s);
    throw new Error(`WebGL shader compile failed: ${log}`);
  }
  return s;
}

let sharedInstance: SharedWebGLRenderer | null = null;
let webglDisabled = false;

function getSharedRenderer(): SharedWebGLRenderer | null {
  if (webglDisabled || typeof document === 'undefined') return null;
  if (sharedInstance && !sharedInstance.contextLost) return sharedInstance;

  try {
    const canvas = document.createElement('canvas');
    const opts: WebGLContextAttributes = {
      alpha: true,
      antialias: true,
      depth: true,
      preserveDrawingBuffer: true,
      premultipliedAlpha: true,
    };
    const gl =
      (canvas.getContext('webgl', opts) as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl', opts) as WebGLRenderingContext | null);
    if (!gl) {
      webglDisabled = true;
      return null;
    }
    sharedInstance = new SharedWebGLRenderer(canvas, gl);
    return sharedInstance;
  } catch {
    webglDisabled = true;
    return null;
  }
}

export function isWebGLSurfaceSupported(): boolean {
  return Boolean(getSharedRenderer());
}

export function renderSurfaceWebGL(params: WebGLSurfaceParams): HTMLCanvasElement | null {
  if (params.n < 2) return null;
  const renderer = getSharedRenderer();
  if (!renderer) return null;
  try {
    return renderer.render(params);
  } catch {
    return null;
  }
}
