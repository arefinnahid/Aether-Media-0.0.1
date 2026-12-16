/**
 * vr-projections.ts — VR projection type definitions and metadata.
 */

/** All supported VR projection types. */
export type VRProjection =
  | 'equirectangular'
  | 'equirectangular_180'
  | 'sbs'
  | 'tb'
  | 'eac'
  | 'cubemap';

/** Maps projection type to the integer uniform value sent to the shader. */
export const PROJECTION_ID: Record<VRProjection, number> = {
  equirectangular:     0,
  equirectangular_180: 1,
  sbs:                 2,
  tb:                  3,
  eac:                 4,
  cubemap:             5,
};

/** Human-readable labels for the settings panel dropdown. */
export const PROJECTION_LABELS: Record<VRProjection, string> = {
  equirectangular:     'Equirectangular 360°',
  equirectangular_180: 'Equirectangular 180°',
  sbs:                 'Side-by-Side 3D',
  tb:                  'Top-Bottom 3D',
  eac:                 'Equi-Angular Cubemap (EAC)',
  cubemap:             'Standard Cubemap',
};

/** All projection keys in display order. */
export const PROJECTION_LIST: VRProjection[] = [
  'equirectangular',
  'equirectangular_180',
  'sbs',
  'tb',
  'eac',
  'cubemap',
];

/** Whether the projection is inherently stereoscopic (has left/right eye data). */
export function isStereoProjection(p: VRProjection): boolean {
  return p === 'sbs' || p === 'tb';
}

/** Default FOV for each projection type (degrees). */
export const DEFAULT_FOV: Record<VRProjection, number> = {
  equirectangular:     90,
  equirectangular_180: 90,
  sbs:                 90,
  tb:                  90,
  eac:                 90,
  cubemap:             90,
};

/**
 * Attempt to infer VR projection from ffprobe metadata.
 * Returns null if the video doesn't appear to be VR.
 */
export function inferProjectionFromMeta(meta: {
  projection?: string;
  stereoMode?: string;
  width?: number;
  height?: number;
}): { projection: VRProjection; eye: 'mono' | 'left' | 'right' } | null {
  const proj = (meta.projection || '').toLowerCase();
  const stereo = (meta.stereoMode || '').toLowerCase();

  // Explicit projection tag
  if (proj.includes('equirectangular')) {
    if (proj.includes('180') || (meta.width && meta.height && Math.abs(meta.width / meta.height - 1.0) < 0.1)) {
      return { projection: 'equirectangular_180', eye: 'mono' };
    }
    // Check for stereo sub-mode
    if (stereo.includes('side') || stereo.includes('sbs') || stereo.includes('left_right')) {
      return { projection: 'sbs', eye: 'left' };
    }
    if (stereo.includes('top') || stereo.includes('tb') || stereo.includes('over_under')) {
      return { projection: 'tb', eye: 'left' };
    }
    return { projection: 'equirectangular', eye: 'mono' };
  }

  if (proj.includes('eac') || proj.includes('equi_angular') || proj.includes('equi-angular')) {
    return { projection: 'eac', eye: 'mono' };
  }

  if (proj.includes('cubemap') || proj.includes('cube')) {
    return { projection: 'cubemap', eye: 'mono' };
  }

  // Aspect-ratio heuristic (no explicit tag)
  if (meta.width && meta.height) {
    const ratio = meta.width / meta.height;
    // 2:1 → likely equirectangular 360°
    if (Math.abs(ratio - 2.0) < 0.08) {
      return { projection: 'equirectangular', eye: 'mono' };
    }
    // 1:1 with high resolution → could be equirect 180° or SBS
    // Don't auto-detect this — too ambiguous
  }

  return null;
}
