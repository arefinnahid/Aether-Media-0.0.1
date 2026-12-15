import { useEffect, useRef } from "react";
import { getElectronApi } from "../electron-bridge";

export interface UseMediaRecordingOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
}

export function useMediaRecording({ videoRef }: UseMediaRecordingOptions) {
  const canvasRecorderRef = useRef<MediaRecorder | null>(null);
  const canvasRecordingIdRef = useRef<string>("");

  useEffect(() => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer) return;

    const handleStartCanvasRecording = (_event: any, data: any) => {
      const downloadId = String(data?.downloadId || "");
      if (!downloadId) return;

      const video = videoRef.current;
      if (!video || video.paused || video.ended) {
        electron.ipcRenderer.send("canvas-recording-error", {
          downloadId,
          message: "No video is currently playing",
        });
        return;
      }

      try {
        // captureStream() throws on DRM-protected content (EME)
        const stream = (video as any).captureStream();

        // Negotiate best mimeType — prefer VP8 (fast HW encoding, less CPU) over VP9
        const mimeTypes = [
          "video/webm;codecs=vp8,opus",
          "video/webm;codecs=vp9,opus",
          "video/webm;codecs=vp8",
          "video/webm;codecs=vp9",
          "video/webm",
        ];
        let selectedMime = "video/webm";
        for (const mt of mimeTypes) {
          if (MediaRecorder.isTypeSupported(mt)) {
            selectedMime = mt;
            break;
          }
        }

        // Adaptive bitrate based on video resolution + user preset
        const h = video.videoHeight || 720;
        const preset =
          localStorage.getItem("rec_bitrate_preset") ||
          localStorage.getItem("pref_recBitratePreset") ||
          "high";
        const bitrateTable: Record<string, number[]> = {
          // [4K, 2K, FHD, HD, SD]
          high: [25_000_000, 14_000_000, 7_000_000, 4_000_000, 2_000_000],
          medium: [16_000_000, 10_000_000, 5_000_000, 3_000_000, 1_500_000],
          low: [10_000_000, 6_000_000, 3_000_000, 2_000_000, 1_000_000],
        };
        const tiers = bitrateTable[preset] || bitrateTable.high;
        let bitsPerSecond: number;
        if (h >= 2160) bitsPerSecond = tiers[0];
        else if (h >= 1440) bitsPerSecond = tiers[1];
        else if (h >= 1080) bitsPerSecond = tiers[2];
        else if (h >= 720) bitsPerSecond = tiers[3];
        else bitsPerSecond = tiers[4];

        const recorder = new MediaRecorder(stream, {
          mimeType: selectedMime,
          videoBitsPerSecond: bitsPerSecond,
        });

        // Promise queue to ensure chunks are sent in strict order
        let chunkQueue = Promise.resolve();

        recorder.ondataavailable = (e: BlobEvent) => {
          if (e.data && e.data.size > 0) {
            chunkQueue = chunkQueue.then(async () => {
              try {
                const arrayBuffer = await e.data.arrayBuffer();
                electron.ipcRenderer.send("canvas-recording-chunk", {
                  downloadId,
                  chunk: new Uint8Array(arrayBuffer),
                });
              } catch (err) {
                console.error("[CANVAS-REC] Failed to send chunk:", err);
              }
            });
          }
        };

        recorder.onstop = () => {
          // Wait for all queued chunks to flush before signaling done
          chunkQueue.then(() => {
            console.log("[CANVAS-REC] MediaRecorder stopped for:", downloadId);
            canvasRecorderRef.current = null;
            canvasRecordingIdRef.current = "";
            electron.ipcRenderer.send("canvas-recording-done", {
              downloadId,
              remuxEnabled:
                (localStorage.getItem("rec_remux_enabled") ??
                  localStorage.getItem("pref_recRemuxEnabled")) !== "false",
              outputFormat:
                localStorage.getItem("rec_output_format") ||
                localStorage.getItem("pref_recOutputFormat") ||
                "mp4",
            });
          });
        };

        recorder.onerror = (e: any) => {
          console.error("[CANVAS-REC] MediaRecorder error:", e);
          canvasRecorderRef.current = null;
          canvasRecordingIdRef.current = "";
          electron.ipcRenderer.send("canvas-recording-error", {
            downloadId,
            message: `Recording error: ${e?.error?.message || "Unknown error"}`,
          });
        };

        canvasRecorderRef.current = recorder;
        canvasRecordingIdRef.current = downloadId;

        // Start recording with 2-second timeslice (larger = less overhead)
        recorder.start(2000);
        console.log(
          `[CANVAS-REC] Started: ${downloadId} (${selectedMime}, ${h}p, ${(
            bitsPerSecond / 1_000_000
          ).toFixed(0)} Mbps)`
        );
      } catch (err: any) {
        console.error("[CANVAS-REC] Failed to start:", err);
        const isDRM =
          err?.name === "NotSupportedError" ||
          err?.message?.includes("protected");
        electron.ipcRenderer.send("canvas-recording-error", {
          downloadId,
          message: isDRM
            ? "DRM-protected streams cannot be recorded"
            : `Cannot start recording: ${err?.message || "Unknown error"}`,
        });
      }
    };

    const handleStopCanvasRecording = (_event: any, data: any) => {
      const downloadId = String(data?.downloadId || "");
      if (
        canvasRecorderRef.current &&
        canvasRecordingIdRef.current === downloadId
      ) {
        console.log(`[CANVAS-REC] Stopping: ${downloadId}`);
        try {
          if (canvasRecorderRef.current.state !== "inactive") {
            canvasRecorderRef.current.stop();
          }
        } catch (err) {
          console.error("[CANVAS-REC] Stop error:", err);
          canvasRecorderRef.current = null;
          canvasRecordingIdRef.current = "";
          electron.ipcRenderer.send("canvas-recording-done", {
            downloadId,
            remuxEnabled:
              (localStorage.getItem("rec_remux_enabled") ??
                localStorage.getItem("pref_recRemuxEnabled")) !== "false",
            outputFormat:
              localStorage.getItem("rec_output_format") ||
              localStorage.getItem("pref_recOutputFormat") ||
              "mp4",
          });
        }
      } else {
        // Recorder not found or mismatched ID — send done anyway to unblock
        electron.ipcRenderer.send("canvas-recording-done", {
          downloadId,
          remuxEnabled:
            (localStorage.getItem("rec_remux_enabled") ??
              localStorage.getItem("pref_recRemuxEnabled")) !== "false",
          outputFormat:
            localStorage.getItem("rec_output_format") ||
            localStorage.getItem("pref_recOutputFormat") ||
            "mp4",
        });
      }
    };

    electron.ipcRenderer.on("start-canvas-recording", handleStartCanvasRecording);
    electron.ipcRenderer.on("stop-canvas-recording", handleStopCanvasRecording);

    return () => {
      electron.ipcRenderer.removeListener(
        "start-canvas-recording",
        handleStartCanvasRecording
      );
      electron.ipcRenderer.removeListener(
        "stop-canvas-recording",
        handleStopCanvasRecording
      );
      // Cleanup any active recorder on unmount
      if (
        canvasRecorderRef.current &&
        canvasRecorderRef.current.state !== "inactive"
      ) {
        try {
          canvasRecorderRef.current.stop();
        } catch {}
      }
    };
  }, [videoRef]);

  return {
    canvasRecorderRef,
    canvasRecordingIdRef,
  };
}
