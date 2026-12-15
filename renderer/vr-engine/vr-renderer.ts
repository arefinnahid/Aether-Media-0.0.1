/**
 * vr-renderer.ts — WebGL2 renderer for VR/360° → flat 2D reprojection.
 *
 * Architecture:
 *   - Creates a WebGL2 context on a provided <canvas>.
 *   - Uploads the current <video> frame each rAF via texImage2D (GPU→GPU, zero copy).
 *   - Runs the reprojection fragment shader to render a flat viewport.
 *   - Exposes camera controls (yaw, pitch, fov) and projection settings.
 *
 * Performance:
 *   - 1 draw call per frame (fullscreen triangle, 3 vertices).
 *   - ~0.1ms CPU per frame (uniform upload + texImage2D call).
 *   - GPU cost: trivial fragment shader — even Intel UHD 630 handles 4K @ 60fps.
 */

import { VERTEX_SRC, FRAGMENT_SRC } from './vr-shaders';
import { mat4RotationYX, mat4InvertRotation, clamp, degToRad } from './vr-math';
import { PROJECTION_ID, type VRProjection } from './vr-projections';

export interface VRRendererOptions {
  canvas: HTMLCanvasElement;
  video: HTMLVideoElement;
  projection?: VRProjection;
  eye?: number;       // 0 = left/mono, 1 = right
  fov?: number;       // degrees
  sensitivity?: number;
  invertY?: boolean;
}

export class VRRenderer {
  // ── WebGL state ────────────────────────────────────────────────────
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private videoTexture: WebGLTexture;
  private vao: WebGLVertexArrayObject;

  // ── Uniform locations ──────────────────────────────────────────────
  private uVideoLoc:      WebGLUniformLocation | null;
  private uInvViewLoc:    WebGLUniformLocation | null;
  private uFovLoc:        WebGLUniformLocation | null;
  private uResolutionLoc: WebGLUniformLocation | null;
  private uProjectionLoc: WebGLUniformLocation | null;
  private uEyeLoc:        WebGLUniformLocation | null;

  // ── Video source ───────────────────────────────────────────────────
  private video: HTMLVideoElement;

  // ── Camera state ───────────────────────────────────────────────────
  private _yaw   = 0;       // radians, horizontal rotation
  private _pitch = 0;       // radians, vertical rotation
  private _fov   = 90;      // degrees

  // ── Configuration ──────────────────────────────────────────────────
  private _projection: VRProjection = 'equirectangular';
  private _eye = 0;
  private _sensitivity = 1.0;
  private _invertY = false;

  // ── Render loop ────────────────────────────────────────────────────
  private animFrameId = 0;
  private _running = false;

  // ── Inertia ────────────────────────────────────────────────────────
  private velocityYaw = 0;
  private velocityPitch = 0;
  private lastFrameTime = 0;
  private readonly FRICTION = 0.94; // velocity multiplier per frame (higher = smoother coast)

  // ── Input tracking ─────────────────────────────────────────────────
  private isDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private boundHandlers: {
    mousedown: (e: MouseEvent) => void;
    mousemove: (e: MouseEvent) => void;
    mouseup:   (e: MouseEvent) => void;
    wheel:     (e: WheelEvent) => void;
    touchstart: (e: TouchEvent) => void;
    touchmove:  (e: TouchEvent) => void;
    touchend:   (e: TouchEvent) => void;
    contextmenu: (e: Event) => void;
  };

  constructor(opts: VRRendererOptions) {
    const { canvas, video, projection, eye, fov, sensitivity, invertY } = opts;
    this.video = video;

    if (projection) this._projection = projection;
    if (eye !== undefined) this._eye = eye;
    if (fov !== undefined) this._fov = fov;
    if (sensitivity !== undefined) this._sensitivity = sensitivity;
    if (invertY !== undefined) this._invertY = invertY;

    // ── Create WebGL2 context ──────────────────────────────────────
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    });
    if (!gl) throw new Error('WebGL2 not supported');
    this.gl = gl;

    // ── Compile shaders & link program ─────────────────────────────
    this.program = this.createProgram(VERTEX_SRC, FRAGMENT_SRC);
    gl.useProgram(this.program);

    // ── Locate uniforms ────────────────────────────────────────────
    this.uVideoLoc      = gl.getUniformLocation(this.program, 'uVideo');
    this.uInvViewLoc    = gl.getUniformLocation(this.program, 'uInvView');
    this.uFovLoc        = gl.getUniformLocation(this.program, 'uFov');
    this.uResolutionLoc = gl.getUniformLocation(this.program, 'uResolution');
    this.uProjectionLoc = gl.getUniformLocation(this.program, 'uProjection');
    this.uEyeLoc        = gl.getUniformLocation(this.program, 'uEye');

    // Set the texture unit for the video sampler
    gl.uniform1i(this.uVideoLoc, 0);

    // ── Create empty VAO (no attributes — vertex IDs generated in shader)
    this.vao = gl.createVertexArray()!;

    // ── Create video texture ───────────────────────────────────────
    this.videoTexture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
    // Clamp-to-edge prevents seam artifacts on equirectangular wrapping
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // ── Bind input handlers ────────────────────────────────────────
    this.boundHandlers = {
      mousedown:   this.onMouseDown.bind(this),
      mousemove:   this.onMouseMove.bind(this),
      mouseup:     this.onMouseUp.bind(this),
      wheel:       this.onWheel.bind(this),
      touchstart:  this.onTouchStart.bind(this),
      touchmove:   this.onTouchMove.bind(this),
      touchend:    this.onTouchEnd.bind(this),
      contextmenu: (e: Event) => e.preventDefault(),
    };
    canvas.addEventListener('mousedown',   this.boundHandlers.mousedown);
    canvas.addEventListener('wheel',       this.boundHandlers.wheel, { passive: false });
    canvas.addEventListener('touchstart',  this.boundHandlers.touchstart, { passive: false });
    canvas.addEventListener('touchmove',   this.boundHandlers.touchmove,  { passive: false });
    canvas.addEventListener('touchend',    this.boundHandlers.touchend);
    canvas.addEventListener('contextmenu', this.boundHandlers.contextmenu);
    // mousemove + mouseup on window so dragging works outside canvas bounds
    window.addEventListener('mousemove', this.boundHandlers.mousemove);
    window.addEventListener('mouseup',   this.boundHandlers.mouseup);
  }

  // ── Public API ───────────────────────────────────────────────────

  start(): void {
    if (this._running) return;
    this._running = true;
    this.lastFrameTime = performance.now();
    this.animFrameId = requestAnimationFrame(this.renderLoop);
  }

  stop(): void {
    this._running = false;
    cancelAnimationFrame(this.animFrameId);
  }

  destroy(): void {
    this.stop();
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;

    // Remove event listeners
    canvas.removeEventListener('mousedown',   this.boundHandlers.mousedown);
    canvas.removeEventListener('wheel',       this.boundHandlers.wheel);
    canvas.removeEventListener('touchstart',  this.boundHandlers.touchstart);
    canvas.removeEventListener('touchmove',   this.boundHandlers.touchmove);
    canvas.removeEventListener('touchend',    this.boundHandlers.touchend);
    canvas.removeEventListener('contextmenu', this.boundHandlers.contextmenu);
    window.removeEventListener('mousemove',   this.boundHandlers.mousemove);
    window.removeEventListener('mouseup',     this.boundHandlers.mouseup);

    // Cleanup GL resources
    gl.deleteTexture(this.videoTexture);
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);

    // Lose context to free GPU memory immediately
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }

  /** Resize the canvas to match its CSS layout size (call on container resize). */
  resize(width: number, height: number): void {
    const canvas = this.gl.canvas as HTMLCanvasElement;
    // Use devicePixelRatio for crisp rendering but cap at 2× to save GPU on 4K displays
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width  = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    this.gl.viewport(0, 0, canvas.width, canvas.height);
  }

  /** Reset camera to front-center view. */
  resetView(): void {
    this._yaw   = 0;
    this._pitch = 0;
    this.velocityYaw   = 0;
    this.velocityPitch = 0;
  }

  // ── Getters & Setters ────────────────────────────────────────────

  get projection(): VRProjection { return this._projection; }
  set projection(p: VRProjection) { this._projection = p; }

  get eye(): number { return this._eye; }
  set eye(e: number) { this._eye = e; }

  get fov(): number { return this._fov; }
  set fov(f: number) { this._fov = clamp(f, 30, 120); }

  get sensitivity(): number { return this._sensitivity; }
  set sensitivity(s: number) { this._sensitivity = clamp(s, 0.1, 3.0); }

  get invertY(): boolean { return this._invertY; }
  set invertY(v: boolean) { this._invertY = v; }

  get yaw(): number { return this._yaw; }
  set yaw(v: number) { this._yaw = v; }

  get pitch(): number { return this._pitch; }
  set pitch(v: number) { this._pitch = clamp(v, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01); }

  // ── Render Loop ──────────────────────────────────────────────────

  private renderLoop = (_now: number): void => {
    if (!this._running) return;

    const now = performance.now();
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05); // cap dt at 50ms
    this.lastFrameTime = now;

    // Apply inertia
    if (!this.isDragging) {
      this._yaw   += this.velocityYaw * dt;
      this._pitch += this.velocityPitch * dt;
      this._pitch  = clamp(this._pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
      this.velocityYaw   *= this.FRICTION;
      this.velocityPitch *= this.FRICTION;
      // Stop when velocity is negligible
      if (Math.abs(this.velocityYaw) < 0.001) this.velocityYaw = 0;
      if (Math.abs(this.velocityPitch) < 0.001) this.velocityPitch = 0;
    }

    this.renderFrame();
    this.animFrameId = requestAnimationFrame(this.renderLoop);
  };

  private renderFrame(): void {
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;

    // Upload current video frame to texture (GPU→GPU zero-copy on Chromium)
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
    // Only upload if video has data to avoid WebGL warnings
    if (this.video.readyState >= 2) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
    }

    // Build inverse view rotation matrix
    const viewMat = mat4RotationYX(this._yaw, this._pitch);
    const invView = mat4InvertRotation(viewMat);

    // Set uniforms
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uInvViewLoc, false, invView);
    gl.uniform1f(this.uFovLoc, degToRad(this._fov));
    gl.uniform2f(this.uResolutionLoc, canvas.width, canvas.height);
    gl.uniform1i(this.uProjectionLoc, PROJECTION_ID[this._projection] ?? 0);
    gl.uniform1i(this.uEyeLoc, this._eye);

    // Draw fullscreen triangle (3 vertices, no buffer — IDs generated in vertex shader)
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ── Shader Compilation ───────────────────────────────────────────

  private createProgram(vSrc: string, fSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fSrc);

    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error(`Shader link failed: ${log}`);
    }

    // Shaders can be deleted after linking — driver keeps them alive
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    return prog;
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile failed (${type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'}): ${log}`);
    }

    return shader;
  }

  // ── Mouse Input ──────────────────────────────────────────────────

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return; // left button only
    this.isDragging = true;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;
    this.velocityYaw   = 0;
    this.velocityPitch = 0;
    (this.gl.canvas as HTMLCanvasElement).style.cursor = 'grabbing';
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.isDragging) return;

    const dx = e.clientX - this.lastMouseX;
    const dy = e.clientY - this.lastMouseY;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;

    const speed = 0.003 * this._sensitivity;
    const yawDelta = dx * speed;
    const pitchDelta = (this._invertY ? 1 : -1) * dy * speed;

    // Apply smoothed movement (exponential smoothing for stability)
    const smooth = 0.6;
    this._yaw   += yawDelta * smooth + this.velocityYaw * 0.004 * (1 - smooth);
    this._pitch += pitchDelta * smooth + this.velocityPitch * 0.004 * (1 - smooth);
    this._pitch  = clamp(this._pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);

    // Store velocity for inertia on release (smoothed)
    this.velocityYaw   = this.velocityYaw * 0.7 + yawDelta * 30 * 0.3;
    this.velocityPitch = this.velocityPitch * 0.7 + pitchDelta * 30 * 0.3;
  };

  private onMouseUp = (_e: MouseEvent): void => {
    this.isDragging = false;
    (this.gl.canvas as HTMLCanvasElement).style.cursor = 'grab';
  };

  // ── Wheel Zoom ───────────────────────────────────────────────────

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 3 : -3;
    this._fov = clamp(this._fov + delta, 30, 120);
  };

  // ── Touch Input ──────────────────────────────────────────────────

  private lastTouchDist = 0;

  private onTouchStart = (e: TouchEvent): void => {
    e.preventDefault();
    if (e.touches.length === 1) {
      this.isDragging = true;
      this.lastMouseX = e.touches[0].clientX;
      this.lastMouseY = e.touches[0].clientY;
      this.velocityYaw   = 0;
      this.velocityPitch = 0;
    } else if (e.touches.length === 2) {
      // Pinch-to-zoom start
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      this.lastTouchDist = Math.sqrt(dx * dx + dy * dy);
    }
  };

  private onTouchMove = (e: TouchEvent): void => {
    e.preventDefault();
    if (e.touches.length === 1 && this.isDragging) {
      const dx = e.touches[0].clientX - this.lastMouseX;
      const dy = e.touches[0].clientY - this.lastMouseY;
      this.lastMouseX = e.touches[0].clientX;
      this.lastMouseY = e.touches[0].clientY;

      const speed = 0.004 * this._sensitivity;
      this._yaw   += dx * speed;
      this._pitch += (this._invertY ? 1 : -1) * dy * speed;
      this._pitch  = clamp(this._pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);

      this.velocityYaw   = this.velocityYaw * 0.7 + dx * speed * 30 * 0.3;
      this.velocityPitch = this.velocityPitch * 0.7 + (this._invertY ? 1 : -1) * dy * speed * 30 * 0.3;
    } else if (e.touches.length === 2) {
      // Pinch-to-zoom
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (this.lastTouchDist > 0) {
        const scale = this.lastTouchDist / dist;
        this._fov = clamp(this._fov * scale, 30, 120);
      }
      this.lastTouchDist = dist;
    }
  };

  private onTouchEnd = (_e: TouchEvent): void => {
    this.isDragging = false;
    this.lastTouchDist = 0;
  };

  // ── Keyboard Controls (called externally) ────────────────────────

  /** Apply a pan delta from keyboard input (WASD only). */
  applyKeyPan(dYaw: number, dPitch: number): void {
    const speed = 0.03 * this._sensitivity;
    this._yaw   += dYaw * speed;
    this._pitch += (this._invertY ? -1 : 1) * dPitch * speed;
    this._pitch  = clamp(this._pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
  }
}
