import React, { useCallback, useRef } from "react";

export interface FreezeVideoTarget {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
}

export interface FreezeCanvasContext2D {
  clearRect: (x: number, y: number, w: number, h: number) => void;
  drawImage: (image: any, dx: number, dy: number, dw: number, dh: number) => void;
}

export interface FreezeCanvasTarget {
  width: number;
  height: number;
  style: {
    transition: string;
    opacity: string;
  };
  getContext: (contextId: "2d") => FreezeCanvasContext2D | null;
}

export function captureFreezeFrame(
  video: FreezeVideoTarget | null,
  canvas: FreezeCanvasTarget | null,
): number | null {
  if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
    if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      try {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.style.transition = 'none';
        canvas.style.opacity = '1';
        return video.currentTime;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function releaseFreezeFrame(
  canvas: FreezeCanvasTarget | null,
  frozenTime: number | null,
  instant = false,
): void {
  if (canvas && (frozenTime !== null || canvas.style.opacity !== '0')) {
    canvas.style.transition = instant ? 'none' : 'opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1)';
    canvas.style.opacity = '0';
  }
}

export function useFrameFreeze(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const frozenTimeRef = useRef<number | null>(null);

  const freezeFrame = useCallback(() => {
    const capturedTime = captureFreezeFrame(videoRef.current, overlayCanvasRef.current);
    if (capturedTime !== null) {
      frozenTimeRef.current = capturedTime;
      return true;
    }
    return false;
  }, [videoRef]);

  const unfreezeFrame = useCallback((instant = false) => {
    releaseFreezeFrame(overlayCanvasRef.current, frozenTimeRef.current, instant);
    frozenTimeRef.current = null;
  }, []);

  return {
    overlayCanvasRef,
    frozenTimeRef,
    freezeFrame,
    unfreezeFrame,
  };
}
