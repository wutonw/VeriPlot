/**
 * 共享 3D 轨道相机与 4×4 透视-视图矩阵模块（右手 Z-up 坐标系）
 * 确保 WebGL 曲面与 Canvas2D 坐标盒 / 刻度 / 等高线 / 3D 散点共用完全相同的投影矩阵（0.0px 对齐）
 */

export interface Camera3DParams {
  width: number;
  height: number;
  cx: number;
  cy: number;
  azimuthDeg: number;
  elevationDeg: number;
  zoom: number;
  panScreenX?: number;
  panScreenY?: number;
  fullBleed?: boolean;
}

export interface Camera3DProjected {
  sx: number;
  sy: number;
  /** 相机空间距离（越大越远） */
  depth: number;
  /** NDC 深度 [-1, 1] */
  ndcZ: number;
  /** 裁剪空间 w（<= 0 表示在相机后方） */
  clipW: number;
}

export interface Camera3D {
  /** 列主序 4×4 MVP 矩阵，可直接传给 WebGL uniformMatrix4fv */
  mvp: Float32Array;
  eye: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  /** 指向目标的单位向量 */
  forward: [number, number, number];
  /** 从目标指向相机的单位向量 */
  eyeDir: [number, number, number];
  project: (x: number, y: number, z: number) => Camera3DProjected;
  /** 判断以 point 为中心、法线为 normal 的平面是否背向相机（用于 3 背面墙坐标盒） */
  isBackFace: (normal: [number, number, number], point: [number, number, number]) => boolean;
}

type V3 = [number, number, number];

function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: V3, b: V3): V3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: V3): V3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** 列主序 4×4 矩阵乘法: out = a * b */
function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export function clampZoom3D(zoom: number | undefined): number {
  const z = typeof zoom === 'number' && Number.isFinite(zoom) ? zoom : 1;
  return Math.max(0.35, Math.min(4.5, z));
}

export function clampElevation3D(el: number | undefined): number {
  const e = typeof el === 'number' && Number.isFinite(el) ? el : 28;
  return Math.max(-89, Math.min(89, e));
}

export function createCamera3D(params: Camera3DParams): Camera3D {
  const width = Math.max(1, params.width);
  const height = Math.max(1, params.height);
  const az = ((params.azimuthDeg || 0) * Math.PI) / 180;
  const el = (clampElevation3D(params.elevationDeg) * Math.PI) / 180;
  const zoom = clampZoom3D(params.zoom);
  const panX = params.panScreenX ?? 0;
  const panY = params.panScreenY ?? 0;

  const cosEl = Math.cos(el);
  const sinEl = Math.sin(el);
  const cosAz = Math.cos(az);
  const sinAz = Math.sin(az);

  const dist = (params.fullBleed ? 3.2 : 5.55) / zoom;
  const eyeDir: V3 = normalize([cosEl * sinAz, -cosEl * cosAz, sinEl]);
  const eye: V3 = [eyeDir[0] * dist, eyeDir[1] * dist, eyeDir[2] * dist];
  const forward: V3 = [-eyeDir[0], -eyeDir[1], -eyeDir[2]];

  // 在接近正顶/正底视（|el| > 88.5°）时平滑切换参考上向量，杜绝万向节翻转
  const worldUp: V3 =
    Math.abs(clampElevation3D(params.elevationDeg)) > 88.5
      ? [-sinAz, cosAz, 0]
      : [0, 0, 1];

  const right = normalize(cross(forward, worldUp));
  const up = normalize(cross(right, forward));

  // 列主序 View 矩阵（lookAt(eye, [0,0,0], up)）
  const view = new Float32Array([
    right[0], up[0], -forward[0], 0,
    right[1], up[1], -forward[1], 0,
    right[2], up[2], -forward[2], 0,
    -dot(right, eye), -dot(up, eye), dot(forward, eye), 1,
  ]);

  // 列主序透视投影矩阵，第 3 列偏置实现画布内精确主点 (cx + panX, cy + panY)
  const fovY = (34 * Math.PI) / 180;
  const f = 1 / Math.tan(fovY * 0.5);
  const aspect = width / height;
  const near = 0.05;
  const far = 100.0;
  const nf = 1 / (near - far);

  const offX = (2 * (params.cx + panX)) / width - 1;
  const offY = 1 - (2 * (params.cy + panY)) / height;

  const proj = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    -offX, -offY, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);

  const mvp = mulMat4(proj, view);

  const project = (x: number, y: number, z: number): Camera3DProjected => {
    const clipX = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
    const clipY = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
    const clipZ = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
    const clipW = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
    const safeW = Math.abs(clipW) < 1e-6 ? 1e-6 : clipW;
    const ndcX = clipX / safeW;
    const ndcY = clipY / safeW;
    const ndcZ = clipZ / safeW;
    // 相机空间深度 = -(viewZ)
    const viewZ = view[2] * x + view[6] * y + view[10] * z + view[14];
    return {
      sx: (ndcX * 0.5 + 0.5) * width,
      sy: (0.5 - ndcY * 0.5) * height,
      depth: -viewZ,
      ndcZ,
      clipW,
    };
  };

  const isBackFace = (normal: V3, point: V3): boolean => {
    const toEye = sub(eye, point);
    return dot(normal, toEye) < 0;
  };

  return {
    mvp,
    eye,
    right,
    up,
    forward,
    eyeDir,
    project,
    isBackFace,
  };
}
