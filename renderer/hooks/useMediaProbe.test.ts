import test from "node:test";
import assert from "node:assert/strict";
import { importTsxModule } from "../test-utils/tsx-test-loader.ts";

test("isM3uPlaylistProbeUrl detects bare .m3u playlists while allowing .m3u8", async () => {
  const { isM3uPlaylistProbeUrl } = await importTsxModule("renderer/hooks/useMediaProbe.ts");

  assert.equal(isM3uPlaylistProbeUrl("https://example.com/list.m3u"), true);
  assert.equal(isM3uPlaylistProbeUrl("http://127.0.0.1:18652/local?path=/tmp/tv.m3u"), true);
  assert.equal(isM3uPlaylistProbeUrl("https://example.com/master.m3u8?token=abc"), false);
  assert.equal(isM3uPlaylistProbeUrl("https://example.com/video.mp4"), false);
});

test("replaceSourceQualityLabel only replaces placeholder Source labels", async () => {
  const { replaceSourceQualityLabel } = await importTsxModule("renderer/hooks/useMediaProbe.ts");

  const unchanged = [{ label: "1080p", value: "0" }];
  assert.strictEqual(replaceSourceQualityLabel(unchanged, "720p"), unchanged);

  const updated = replaceSourceQualityLabel(
    [{ label: "Auto", value: "-1" }, { label: "Source", value: "0" }],
    "1280 x 720",
  );
  assert.deepEqual(updated, [
    { label: "Auto", value: "-1" },
    { label: "1280 x 720", value: "0" },
  ]);
});

test("mergeProbeQualityOptions deduplicates, updates matching value, updates singleton, or appends", async () => {
  const { mergeProbeQualityOptions } = await importTsxModule("renderer/hooks/useMediaProbe.ts");

  // Already exists -> unchanged reference
  const existing = [{ label: "1920 x 1080", value: "http://a.mp4", format: "MP4" }];
  assert.strictEqual(mergeProbeQualityOptions(existing, "1920 x 1080", "http://a.mp4", "mp4"), existing);

  // Matches current videoSrc -> updates label in-place
  assert.deepEqual(
    mergeProbeQualityOptions(
      [{ label: "Auto", value: "auto" }, { label: "Stream", value: "http://a.mp4" }],
      "1280 x 720",
      "http://a.mp4",
      "mp4",
    ),
    [{ label: "Auto", value: "auto" }, { label: "1280 x 720", value: "http://a.mp4" }],
  );

  // Single option -> replaces its label
  assert.deepEqual(
    mergeProbeQualityOptions([{ label: "Auto", value: "Auto", format: "UND" }], "720p", "http://other", "mp4"),
    [{ label: "720p", value: "Auto", format: "UND" }],
  );

  // Multiple unrelated options -> appends probed entry
  assert.deepEqual(
    mergeProbeQualityOptions(
      [{ label: "Auto", value: "Auto" }, { label: "480p", value: "http://480" }],
      "1080p",
      "http://1080",
      "mkv",
    ),
    [
      { label: "Auto", value: "Auto" },
      { label: "480p", value: "http://480" },
      { label: "1080p", value: "http://1080", format: "MKV" },
    ],
  );
});

test("buildShakaStatsSnapshot merges Shaka stats, active variant codecs, and video dimensions/volume", async () => {
  const { buildShakaStatsSnapshot } = await importTsxModule("renderer/hooks/useMediaProbe.ts");

  const player = {
    getStats: () => ({ streamBandwidth: 4_500_000, decodedFrames: 120 }),
    getVariantTracks: () => [
      { active: false, videoCodec: "avc1", audioCodec: "mp4a" },
      { active: true, videoCodec: "av01", audioCodec: "opus" },
    ],
  } as any;

  assert.deepEqual(
    buildShakaStatsSnapshot(player, { videoWidth: 1920, videoHeight: 1080, muted: false, volume: 0.75 }),
    {
      streamBandwidth: 4_500_000,
      decodedFrames: 120,
      _videoCodec: "av01",
      _audioCodec: "opus",
      _nativeWidth: 1920,
      _nativeHeight: 1080,
      _volume: 0.75,
    },
  );

  assert.equal(
    buildShakaStatsSnapshot(player, { videoWidth: 0, videoHeight: 0, muted: true, volume: 0.9 })._volume,
    0,
  );
});

test("shouldSkipFfprobeForStream skips DASH manifests and DRM streams while allowing progressive/HLS", async () => {
  const { isDashManifestProbeUrl, shouldSkipFfprobeForStream, extractShakaTrackSummary } =
    await importTsxModule("renderer/hooks/useMediaProbe.ts");

  assert.equal(
    isDashManifestProbeUrl("http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.example%2Fcenc.mpd&rid=123"),
    true,
  );
  assert.equal(
    isDashManifestProbeUrl("http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.example%2Fstream&drm=clearkey"),
    true,
  );
  assert.equal(
    shouldSkipFfprobeForStream("http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.example%2Fcenc.mpd"),
    true,
  );
  assert.equal(
    shouldSkipFfprobeForStream("https://cdn.example/live/master.m3u8", { hasDrm: true }),
    true,
  );
  assert.equal(
    shouldSkipFfprobeForStream("https://cdn.example/video.mp4"),
    false,
  );

  const summary = extractShakaTrackSummary({
    getVariantTracks: () => [
      { active: false, videoCodec: "avc1.4d401f", audioCodec: "mp4a.40.2", bandwidth: 1_500_000, height: 720 },
      { active: true, videoCodec: "hvc1.1.6.L120.90", audioCodec: "ec-3", bandwidth: 5_200_000, frameRate: 60, height: 1080 },
    ],
  });
  assert.deepEqual(summary, {
    format: "DASH",
    videoCodec: "hevc",
    audioCodec: "eac3",
    bitrate: 5_200_000,
    fps: 60,
    resolution: "1080p",
  });
});
