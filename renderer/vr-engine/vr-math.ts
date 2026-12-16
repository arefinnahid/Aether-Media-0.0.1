/**
 * vr-math.ts — Minimal linear algebra for the VR viewport.
 *
 * All matrices are column-major Float32Arrays (WebGL convention).
 * No external dependencies.
 */

/** 4×4 identity matrix. */
export function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/**
 * Build a rotation matrix from yaw (Y-axis) and pitch (X-axis).
 * Order: R = Ry(yaw) · Rx(pitch)
 * This represents "look direction": yaw rotates horizontally, pitch vertically.
 */
export function mat4RotationYX(yaw: number, pitch: number): Float32Array {
  const cy = Math.cos(yaw),  sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);

  // Column-major layout
  const m = new Float32Array(16);
  //  col 0        col 1       col 2       col 3
  m[0]  = cy;      m[4] = 0;   m[8]  = -sy;    m[12] = 0;
  m[1]  = sy * sp; m[5] = cp;  m[9]  =  cy * sp; m[13] = 0;
  m[2]  = sy * cp; m[6] = -sp; m[10] =  cy * cp; m[14] = 0;
  m[3]  = 0;       m[7] = 0;   m[11] = 0;        m[15] = 1;
  return m;
}

/**
 * Invert a pure rotation matrix (orthogonal matrix → inverse = transpose).
 * Only valid when the matrix has no scale/translation, which is always
 * the case for our view rotation.
 */
export function mat4InvertRotation(m: Float32Array): Float32Array {
  const out = new Float32Array(16);
  // Transpose the upper-left 3×3
  out[0] = m[0]; out[4] = m[1]; out[8]  = m[2];
  out[1] = m[4]; out[5] = m[5]; out[9]  = m[6];
  out[2] = m[8]; out[6] = m[9]; out[10] = m[10];
  // Last row/col stays identity
  out[3] = 0; out[7] = 0; out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
  return out;
}

/** Clamp a number between min and max. */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Convert degrees to radians. */
export function degToRad(deg: number): number {
  return deg * (Math.PI / 180);
}

/** Convert radians to degrees. */
export function radToDeg(rad: number): number {
  return rad * (180 / Math.PI);
}

/**
 * Smooth-damp a value toward a target (for inertia/momentum scrolling).
 * Returns [newValue, newVelocity].
 */
export function smoothDamp(
  current: number,
  target: number,
  velocity: number,
  smoothTime: number,
  dt: number,
): [number, number] {
  const omega = 2 / Math.max(smoothTime, 0.0001);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  const newVel = (velocity - omega * temp) * exp;
  const newVal = target + (change + temp) * exp;
  return [newVal, newVel];
}
