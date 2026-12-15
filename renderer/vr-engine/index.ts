/**
 * vr-engine/index.ts — Barrel export for the VR engine module.
 */
export { VRViewport } from './VRViewport';
export type { VRViewportProps } from './VRViewport';
export { VRRenderer } from './vr-renderer';
export type { VRRendererOptions } from './vr-renderer';
export {
  type VRProjection,
  PROJECTION_ID,
  PROJECTION_LABELS,
  PROJECTION_LIST,
  isStereoProjection,
  DEFAULT_FOV,
  inferProjectionFromMeta,
} from './vr-projections';
export {
  mat4Identity,
  mat4RotationYX,
  mat4InvertRotation,
  clamp,
  degToRad,
  radToDeg,
  smoothDamp,
} from './vr-math';
