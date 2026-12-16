import test from "node:test";
import assert from "node:assert/strict";
import {
  captureFreezeFrame,
  releaseFreezeFrame,
  type FreezeCanvasTarget,
  type FreezeVideoTarget,
} from "./useFrameFreeze.ts";

function makeCanvas() {
  const calls: string[] = [];
  const ctx = {
    clearRect: (x: number, y: number, w: number, h: number) => {
      calls.push(`clear:${x},${y},${w},${h}`);
    },
    drawImage: (_img: any, dx: number, dy: number, dw: number, dh: number) => {
      calls.push(`draw:${dx},${dy},${dw},${dh}`);
    },
  };
  const canvas: FreezeCanvasTarget = {
    width: 100,
    height: 100,
    style: { transition: "", opacity: "0" },
    getContext: () => ctx,
  };
  return { canvas, calls };
}

test("captureFreezeFrame draws video frame, updates dimensions, and reveals canvas", () => {
  const { canvas, calls } = makeCanvas();
  const video: FreezeVideoTarget = {
    readyState: 4,
    videoWidth: 1920,
    videoHeight: 1080,
    currentTime: 42.5,
  };

  const captured = captureFreezeFrame(video, canvas);
  assert.equal(captured, 42.5);
  assert.equal(canvas.width, 1920);
  assert.equal(canvas.height, 1080);
  assert.equal(canvas.style.transition, "none");
  assert.equal(canvas.style.opacity, "1");
  assert.deepEqual(calls, ["clear:0,0,1920,1080", "draw:0,0,1920,1080"]);
});

test("captureFreezeFrame returns null when video not ready, missing dimensions, or draw throws", () => {
  const { canvas } = makeCanvas();
  assert.equal(captureFreezeFrame(null, canvas), null);
  assert.equal(
    captureFreezeFrame({ readyState: 1, videoWidth: 1920, videoHeight: 1080, currentTime: 10 }, canvas),
    null,
  );
  assert.equal(
    captureFreezeFrame({ readyState: 4, videoWidth: 0, videoHeight: 1080, currentTime: 10 }, canvas),
    null,
  );

  const throwingCanvas: FreezeCanvasTarget = {
    width: 0,
    height: 0,
    style: { transition: "", opacity: "0" },
    getContext: () => ({
      clearRect: () => {},
      drawImage: () => {
        throw new Error("tainted canvas");
      },
    }),
  };
  assert.equal(
    captureFreezeFrame({ readyState: 4, videoWidth: 1280, videoHeight: 720, currentTime: 3 }, throwingCanvas),
    null,
  );
});

test("releaseFreezeFrame restores opacity with instant or animated transition", () => {
  const { canvas } = makeCanvas();
  canvas.style.opacity = "1";

  releaseFreezeFrame(canvas, 42.5, false);
  assert.equal(canvas.style.opacity, "0");
  assert.equal(canvas.style.transition, "opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1)");

  canvas.style.opacity = "1";
  releaseFreezeFrame(canvas, null, true);
  assert.equal(canvas.style.opacity, "0");
  assert.equal(canvas.style.transition, "none");

  // Already hidden and no frozenTime -> untouched
  canvas.style.transition = "keep";
  canvas.style.opacity = "0";
  releaseFreezeFrame(canvas, null, false);
  assert.equal(canvas.style.transition, "keep");
});
