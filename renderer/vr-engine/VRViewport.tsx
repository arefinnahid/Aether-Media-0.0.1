/**
 * VRViewport.tsx — React component that overlays a WebGL2 canvas on the video
 * for VR/360° → 2D flat reprojection.
 *
 * Mounts/unmounts the VRRenderer when `active` toggles.
 * Forwards camera settings (projection, fov, eye, sensitivity) to the renderer.
 */

import React, { useRef, useEffect, useCallback } from 'react';
import { VRRenderer } from './vr-renderer';
import type { VRProjection } from './vr-projections';

export interface VRViewportProps {
  /** Ref to the existing <video> element. */
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Current VR projection type. */
  projection: VRProjection;
  /** Stereo eye: 'mono' | 'left' | 'right'. */
  eye: 'mono' | 'left' | 'right';
  /** Field of view in degrees (30–120). */
  fov: number;
  /** Whether VR viewport is active. */
  active: boolean;
  /** Mouse sensitivity (0.1–3.0). */
  sensitivity: number;
  /** Invert Y axis for mouse look. */
  invertY: boolean;
  /** Callback when user changes FOV via scroll/pinch. */
  onFovChange: (fov: number) => void;
  /** Callback to reset view (triggers from parent). */
  resetSignal?: number;
}

const EYE_MAP: Record<string, number> = { mono: 0, left: 0, right: 1 };

export const VRViewport: React.FC<VRViewportProps> = ({
  videoRef,
  projection,
  eye,
  fov,
  active,
  sensitivity,
  invertY,
  onFovChange,
  resetSignal,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<VRRenderer | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const keyStateRef = useRef<Set<string>>(new Set());
  const keyAnimRef = useRef(0);

  // ── Initialize / teardown renderer ─────────────────────────────
  useEffect(() => {
    if (!active) {
      // Cleanup on deactivation
      if (rendererRef.current) {
        rendererRef.current.destroy();
        rendererRef.current = null;
      }
      return;
    }

    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    try {
      const renderer = new VRRenderer({
        canvas,
        video,
        projection,
        eye: EYE_MAP[eye] ?? 0,
        fov,
        sensitivity,
        invertY,
      });

      rendererRef.current = renderer;

      // Initial resize to match container
      const container = containerRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        renderer.resize(rect.width, rect.height);
      }

      renderer.start();

      // Set up ResizeObserver for responsive canvas sizing
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            renderer.resize(width, height);
          }
        }
      });
      if (container) ro.observe(container);
      resizeObserverRef.current = ro;

      return () => {
        ro.disconnect();
        resizeObserverRef.current = null;
        renderer.destroy();
        rendererRef.current = null;
      };
    } catch (err) {
      console.error('[VR] Failed to initialize WebGL2 renderer:', err);
      return;
    }
    // Only re-init when active toggles — other props are synced individually below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // ── Sync projection ────────────────────────────────────────────
  useEffect(() => {
    if (rendererRef.current) {
      rendererRef.current.projection = projection;
    }
  }, [projection]);

  // ── Sync eye ───────────────────────────────────────────────────
  useEffect(() => {
    if (rendererRef.current) {
      rendererRef.current.eye = EYE_MAP[eye] ?? 0;
    }
  }, [eye]);

  // ── Sync FOV ───────────────────────────────────────────────────
  useEffect(() => {
    if (rendererRef.current) {
      rendererRef.current.fov = fov;
    }
  }, [fov]);

  // ── Sync sensitivity ──────────────────────────────────────────
  useEffect(() => {
    if (rendererRef.current) {
      rendererRef.current.sensitivity = sensitivity;
    }
  }, [sensitivity]);

  // ── Sync invertY ──────────────────────────────────────────────
  useEffect(() => {
    if (rendererRef.current) {
      rendererRef.current.invertY = invertY;
    }
  }, [invertY]);

  // ── Handle reset view signal ──────────────────────────────────
  useEffect(() => {
    if (resetSignal && rendererRef.current) {
      rendererRef.current.resetView();
    }
  }, [resetSignal]);

  // ── Poll renderer FOV for external changes (scroll/pinch) ─────
  const lastFovRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active) {
      lastFovRef.current = null;
      return;
    }

    const interval = setInterval(() => {
      if (rendererRef.current) {
        const currentFov = rendererRef.current.fov;
        if (lastFovRef.current === null || Math.abs(currentFov - lastFovRef.current) > 0.01) {
          lastFovRef.current = currentFov;
          onFovChange(currentFov);
        }
      }
    }, 200);

    return () => clearInterval(interval);
  }, [active, onFovChange]);

  // ── Keyboard pan (WASD only — arrow keys reserved for seek/volume) ──
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (!rendererRef.current) return;
    const key = e.key.toLowerCase();
    if (['w', 'a', 's', 'd'].includes(key)) {
      keyStateRef.current.add(key);
    }
  }, []);

  const handleKeyUp = useCallback((e: KeyboardEvent) => {
    keyStateRef.current.delete(e.key.toLowerCase());
  }, []);

  // Keyboard animation loop — applies continuous pan while keys are held
  useEffect(() => {
    if (!active) return;

    const panLoop = () => {
      const r = rendererRef.current;
      if (!r) { keyAnimRef.current = requestAnimationFrame(panLoop); return; }

      const keys = keyStateRef.current;
      let dYaw = 0, dPitch = 0;
      if (keys.has('a')) dYaw  -= 1;
      if (keys.has('d')) dYaw  += 1;
      if (keys.has('w')) dPitch -= 1;
      if (keys.has('s')) dPitch += 1;

      if (dYaw !== 0 || dPitch !== 0) {
        r.applyKeyPan(dYaw, dPitch);
      }

      keyAnimRef.current = requestAnimationFrame(panLoop);
    };

    keyAnimRef.current = requestAnimationFrame(panLoop);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup',   handleKeyUp);

    return () => {
      cancelAnimationFrame(keyAnimRef.current);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup',   handleKeyUp);
      keyStateRef.current.clear();
    };
  }, [active, handleKeyDown, handleKeyUp]);

  if (!active) return null;

  return (
    <div
      ref={containerRef}
      className="vr-viewport-container"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        zIndex: 1,
        cursor: 'grab',
        overflow: 'hidden',
      }}
    >
      <canvas
        ref={canvasRef}
        className="vr-viewport-canvas"
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
        }}
      />
      {/* VR mode indicator badge */}
      <div
        className="vr-mode-badge"
        style={{
          position: 'absolute',
          top: '12px',
          left: '12px',
          padding: '4px 10px',
          borderRadius: '6px',
          background: 'rgba(0, 0, 0, 0.55)',
          backdropFilter: 'blur(8px)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          color: 'rgba(255, 255, 255, 0.7)',
          fontSize: '11px',
          fontWeight: 500,
          letterSpacing: '0.3px',
          pointerEvents: 'none',
          userSelect: 'none',
          zIndex: 2,
          transition: 'opacity 0.3s ease',
        }}
      >
        360° View
      </div>
    </div>
  );
};
