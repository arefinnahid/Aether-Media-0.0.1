# WebTorrent Desktop — Exact Streaming Strategy (Step by Step)

Source of truth: [`webtorrent/webtorrent-desktop@master`](https://github.com/webtorrent/webtorrent-desktop/tree/master)
plus the streaming internals it relies on in [`webtorrent/webtorrent@master`](https://github.com/webtorrent/webtorrent)
(`lib/server.js`, `lib/file.js`, `lib/file-iterator.js`, `lib/torrent.js`).

The headline: **WebTorrent Desktop never buffers before playback and never probes the file before playback.**
It waits only for torrent *metadata*, starts an HTTP server, hands `http://localhost:PORT/<index>` to a plain
`<video>` tag, and lets the piece picker + HTTP range requests do everything else.

---

## 0. The pipeline in one diagram

```
magnet/torrent
   ↓ client.add()                       (torrent process, hidden window)
'metadata' → 'ready'                    (files known; NOTHING downloaded yet)
   ↓ torrent.deselect(0, N-1, false)    (drop the whole-torrent selection)
   ↓ file.select()                      (select only wanted files)
   ↓ torrent.createServer(); server.listen(0)
   ↓ IPC 'wt-server-running' { localURL: 'http://localhost:PORT' }
   ↓ <video src={localURL + '/' + fileIndex} autoPlay>
Chromium issues Range: bytes=0-           → server answers 206, streams head
Chromium issues Range: bytes=<tail>-      → server answers 206, streams moov
Each range request:
   FileIterator → torrent._select(startPiece, endPiece, 1, null, true)   // stream selection
   per piece:     torrent.critical(i, i + criticalLength)                // ~1 MB lookahead
   on close:      torrent._deselect(startPiece, endPiece, true)          // cancel old stream
```

There is **no `MIN_BUFFER_BYTES`**, **no `TAIL_BUFFER_BYTES`**, **no ffprobe**, and **no "is it ready yet" polling**
anywhere in that path. Seeking is not special-cased either — a seek is just a new range request that creates a new
iterator, which re-selects and re-prioritises pieces automatically.

---

## Step 1 — Run the torrent engine in a separate process

`src/renderer/webtorrent.js` runs in a **hidden window**, entirely separate from the UI window:

> "To keep the UI snappy, we run WebTorrent in its own hidden window, a separate process from the main window."

All communication is IPC messages (`wt-start-torrenting`, `wt-start-server`, `wt-select-files`, `wt-metadata`,
`wt-ready`, `wt-server-running`, …). Consequence: piece verification and hashing never block the UI or the
video element's event loop.

**Your port:** you already have a separate module; make sure the heavy work (hashing, probing) is never on the
same tick as the IPC reply that unblocks the player.

## Step 2 — Add the torrent; only wait for `ready`

```js
function startTorrenting (torrentKey, torrentID, path, fileModtimes, selections) {
  const torrent = client.add(torrentID, { path, fileModtimes })
  torrent.key = torrentKey
  addTorrentEvents(torrent)
  // Only download the files the user wants, not necessarily all files
  torrent.once('ready', () => selectFiles(torrent, selections))
}
```

Events emitted upward, in order: `infoHash` → `metadata` → `ready` → (much later) `done`.
`ready` means *the file list and piece map exist* — it does **not** mean any data was downloaded.
This is the only gate before playback.

## Step 3 — Replace the whole-torrent selection with per-file selections

```js
function selectFiles (torrentOrInfoHash, selections) {
  ...
  if (!selections) selections = new Array(torrent.files.length).fill(true)

  // Remove default selection (whole torrent)
  torrent.deselect(0, torrent.pieces.length - 1, false)

  // Add selections (individual files)
  selections.forEach((selection, i) => {
    const file = torrent.files[i]
    if (selection) file.select()
    else file.deselect()
  })
}
```

`file.select()` → `torrent.select(file._startPiece, file._endPiece, priority)`.
This is the *background* download of the movie file. It runs at normal priority and is deliberately separate
from the *stream* selection created later by each HTTP range request (Step 6), which runs at priority 1 and is
tagged `isStreamSelection`.

**Why it matters:** without the `deselect(0, N-1)` the client keeps a whole-torrent selection whose pieces
compete with the streaming window — that is one of the ways a 9 GB torrent ends up downloading 6.81 GB
before playing.

## Step 4 — Start the HTTP server as soon as the torrent is ready

`playback-controller.js` → `openPlayer()`:

```js
openPlayer (infoHash, index, cb) {
  state.playing.infoHash = torrentSummary.infoHash
  state.playing.isReady = false
  sound.play('PLAY')
  this.startServer(torrentSummary)     // does NOT block
  ipcRenderer.send('onPlayerOpen')
  this.updatePlayer(infoHash, index, true, cb)   // renders the <video> immediately
}

startServer (torrentSummary) {
  if (torrentSummary.status === 'paused') {
    dispatch('startTorrentingSummary', torrentSummary.torrentKey)
    ipcRenderer.once('wt-ready-' + torrentSummary.infoHash, () => onTorrentReady())
  } else {
    onTorrentReady()
  }
  function onTorrentReady () {
    ipcRenderer.send('wt-start-server', torrentSummary.infoHash)
    ipcRenderer.once('wt-server-running', () => { state.playing.isReady = true })
  }
}
```

Note `openPlayer` calls `cb()` from `updatePlayer` **without waiting for the server**. The player page mounts,
shows a spinner, and re-renders when `state.server` appears. `isReady` is used only for telemetry/spinner —
never as a gate on sending the URL.

In the torrent process:

```js
function startServer (infoHash) {
  const torrent = client.get(infoHash)
  if (torrent.ready) startServerFromReadyTorrent(torrent)
  else torrent.once('ready', () => startServerFromReadyTorrent(torrent))
}

function startServerFromReadyTorrent (torrent) {
  if (server) return
  server = torrent.createServer()
  server.listen(0, () => {                      // port 0 = OS picks a free port
    const port = server.address().port
    const info = {
      torrentKey: torrent.key,
      localURL: 'http://localhost:' + port,
      networkURL: 'http://' + networkAddress() + ':' + port,
      networkAddress: networkAddress()
    }
    ipcRenderer.send('wt-server-running', info)
    ipcRenderer.send('wt-server-' + torrent.infoHash, info)
  })
}

function stopServer () {
  if (!server) return
  server.destroy()
  server = null
}
```

One server per playback session, destroyed on `closePlayer` (`ipcRenderer.send('wt-stop-server')`).

## Step 5 — Point a plain media element at the server and walk away

`player-page.js` renders (simplified from the real JSX):

```js
<video
  src={state.server.localURL + '/' + state.playing.fileIndex}
  autoPlay
  onLoadedMetadata={onLoadedMetadata}
  onEnded={onEnded}
  onTimeUpdate={...}
  onError={...}
/>
```

Everything else is derived *after the fact* from the media element itself:

```js
function onLoadedMetadata (e) {
  const mediaElement = e.target
  if (state.playing.type === 'video') {
    if (mediaElement.videoTracks.length === 0) dispatch('mediaError', 'Video codec unsupported')
    if (mediaElement.audioTracks.length === 0) dispatch('mediaError', 'Audio codec unsupported')
    dispatch('mediaSuccess')
    dispatch('setDimensions', { width: mediaElement.videoWidth, height: mediaElement.videoHeight })
    // audio track menu is built from mediaElement.audioTracks, not from ffprobe
    ...
  }
}
```

**This is the single most important thing to copy.** Track lists, duration, dimensions and codec-support errors
come from Chromium's own demuxer via `loadedmetadata`, `videoTracks`, `audioTracks`, `textTracks`. WebTorrent
Desktop runs **no ffprobe at all** in the playback path. Seeking is `mediaElement.currentTime = t`; the browser
issues the right range request. Resume is the same (`state.playing.jumpToTime`).

Audio-only files are the one exception: `music-metadata` is streamed *in the background* after playback starts
(`wt-get-audio-metadata`), and results arrive later over IPC — exactly the "probe in background, emit later"
pattern your plan proposes.

Teardown matters too:

```js
onComponentWillUnmount () {
  const tag = document.querySelector('audio,video')
  if (!tag) return
  tag.pause(); tag.src = ''; tag.load()   // stop Chromium from fetching more data
}
```

## Step 6 — How the server answers, and why it never deadlocks

`webtorrent/lib/server.js`, `serveFile()`:

```js
res.headers['Accept-Ranges'] = 'bytes'
res.headers['Content-Type'] = file.type
res.headers['transferMode.dlna.org'] = 'Streaming'
res.headers['contentFeatures.dlna.org'] = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=017000...'

let range = rangeParser(file.length, req.headers.range || '')
if (Array.isArray(range)) {
  res.status = 206                      // range understood
  range = range[0]                      // no multi-range support, first range only
  res.headers['Content-Range'] = `bytes ${range.start}-${range.end}/${file.length}`
  res.headers['Content-Length'] = range.end - range.start + 1
} else {
  res.statusCode = 200
  range = null
  res.headers['Content-Length'] = file.length
}

if (req.method === 'GET') {
  const iterator = file[Symbol.asyncIterator](range)   // lazy: nothing downloaded yet
  res.body = Readable.from(iterator)
} else {
  res.body = false                                     // HEAD: headers only
}
```

Key properties:

- **HEAD and the headers are answered instantly** from metadata (`file.length`, `file.type`). Chromium's first
  probe therefore succeeds in milliseconds even at 0 % downloaded. That alone kills "stuck on loading".
- `Content-Length` / `Content-Range` are computed from metadata, never from what's on disk.
- The body is a lazy async iterator. Bytes are produced *as pieces verify*. There is **no timeout and no partial
  response** — and it still works, because the iterator prioritises exactly the pieces it is waiting on (below).

## Step 7 — The piece prioritisation trick (`FileIterator`)

`webtorrent/lib/file-iterator.js` — this is the heart of the strategy:

```js
constructor (file, { start, end }) {
  this._pieceLength = file._torrent.pieceLength
  this._startPiece = (start + file.offset) / this._pieceLength | 0
  this._endPiece   = (end   + file.offset) / this._pieceLength | 0
  this._piece  = this._startPiece
  this._offset = (start + file.offset) - (this._startPiece * this._pieceLength)
  this._missing = end - start + 1

  // lookahead: ~1 MB worth of pieces, at least 2 (min(1MB/pieceLength, 2))
  this._criticalLength = Math.min((1024 * 1024 / this._pieceLength) | 0, 2)

  // priority 1, isStreamSelection = true
  this._torrent._select(this._startPiece, this._endPiece, 1, null, true)
  this.destroyed = false
}

next () {
  return new Promise((resolve, reject) => {
    if (this._missing === 0 || this.destroyed) { resolve({ done: true }); return this.destroy() }

    const pump = (index, opts) => {
      if (!this._torrent.bitfield.get(index)) {
        // piece not here yet: wait for 'verified' and mark it + lookahead CRITICAL
        const listener = i => {
          if (i === index || this.destroyed) {
            this._torrent.removeListener('verified', listener)
            if (i === index) pump(index, opts)
            else resolve({ done: true })
          }
        }
        this._torrent.on('verified', listener)
        return this._torrent.critical(index, index + this._criticalLength)
      }
      this._torrent.store.get(index, opts, (err, buffer) => { ... resolve({ value: buffer, done: false }) })
    }

    const length = Math.min(this._missing, this._pieceLength - this._offset)
    pump(this._piece++, { length, offset: this._offset })
    this._missing -= length
    this._offset = 0
  })
}

destroy (cb = _ => {}, err) {
  if (this.destroyed) return
  this.destroyed = true
  if (!this._torrent.destroyed) {
    this._torrent._deselect(this._startPiece, this._endPiece, true)   // cancel stream selection
  }
  this.emit('return')
  cb(err)
}
```

Read that as four rules:

1. **Every range request creates a high-priority selection** over exactly the requested byte range
   (`priority 1`, `isStreamSelection: true`). Selections are kept sorted by priority
   (`this._selections.sort((a, b) => b.priority - a.priority)`), so stream pieces outrank the background
   file selection from Step 3.
2. **Only the piece currently being awaited (plus ~1 MB of lookahead) is marked `critical`.**
   `torrent.critical(i, i + criticalLength)` makes `_request(wire, piece, true)` allow duplicate/"hotswap"
   requests for that piece from multiple peers — i.e. the *urgent* window is tiny and moves with the playhead.
   It is a moving 2-piece / 1 MB window, **not** a 100-piece burst.
3. **Seeking is free.** Chromium closes the old response, the old iterator's `destroy()` runs
   `_deselect(..., isStreamSelection = true)` which removes the *previous* stream selection, and the new
   request builds a fresh selection around the new offset. No manual "on seek, reprioritise" code exists in
   WebTorrent Desktop.
4. **Default strategy is `sequential`** (`this.strategy = opts.strategy || 'sequential'` in `torrent.js`), so
   within a selection pieces are requested front-to-back — correct for video. `rarest` is only for pure
   downloading.

Supporting machinery in `torrent.js` you get for free by using these APIs:

- `_gcSelections()` advances `selection.offset` past pieces that already verified and removes finished
  selections, so the request window slides forward with playback.
- `speedRanker()` avoids assigning near-deadline pieces to slow peers (`SPEED_THRESHOLD`), and hotswap kicks
  in for critical pieces — this is what rescues playback when one peer stalls.

## Step 8 — Progress reporting is a 1 Hz poll, separate from playback

```js
setInterval(updateTorrentProgress, 1000)
```

`updateTorrentProgress()` diffs against `prevProgress` and only sends IPC when something changed. Progress UI
never gates or slows the stream.

---

## What to change in Aether Media (mapping to your plan)

Your plan is directionally right; here is the WebTorrent-Desktop-exact version of each item.

### `electron/torrent-stream-main.cjs`

| # | Your plan | WebTorrent Desktop equivalent |
|---|---|---|
| 1 | Remove `checkReady()` / `MIN_BUFFER_BYTES` / `TAIL_BUFFER_BYTES` | ✅ Correct. Resolve on `torrent.once('ready')` only. There is no buffer gate anywhere in the reference implementation. |
| 2 | Move ffprobe off the critical path | ✅ Correct, and go further: **don't ffprobe the network stream at all**. Get duration/dimensions/audio tracks from the `<video>` element's `loadedmetadata` + `videoTracks`/`audioTracks`. If you still want ffprobe for subtitles/codec names, run it against the *local HTTP URL* after `canplay`, or only once `file.done`. |
| 3 | "Startup burst of 100 critical pieces" + "last 2 pieces critical" | ⚠️ **Do the opposite.** Reference uses `critical(i, i + min(1MB/pieceLength, 2))` — a *2-piece* moving window, plus a normal `select(startPiece, endPiece, priority 1)` for the requested range. A 100-piece critical burst floods peers with duplicate/hotswap requests and starves the tail request the demuxer actually needs. Don't pre-mark the tail either: let Chromium's own `Range: bytes=N-` for the moov atom create that selection naturally. Just make sure your handler answers arbitrary ranges. |
| 4 | Timeout on `createReadStream` → send partial data | ⚠️ **Don't.** A short response with a `Content-Length` you already promised makes Chromium error out (`PIPELINE_ERROR_READ` / net::ERR_CONTENT_LENGTH_MISMATCH). The reference blocks indefinitely and it's fine, because (a) headers/HEAD answer instantly from metadata and (b) the awaited piece is critical. If you want protection, destroy the response on client disconnect (`req.on('close')` → `iterator.return()`/`stream.destroy()`) and let the player retry — never truncate a 206. |
| — | *(missing from your plan)* | `torrent.deselect(0, torrent.pieces.length - 1, false)` on ready, then `file.select()` on the playing file only. Prevents whole-torrent download. |
| — | *(missing from your plan)* | Answer `HEAD` and all headers (`Accept-Ranges`, `Content-Type`, `Content-Length`, `Content-Range`, DLNA headers) purely from metadata, with `Cache-Control: no-cache, no-store, must-revalidate, max-age=0` and `Expires: 0`. |
| — | *(missing from your plan)* | Tear down the per-range selection when the response closes (`_deselect(start, end, isStreamSelection=true)`), otherwise abandoned seeks keep competing for bandwidth forever. |
| — | *(missing from your plan)* | Use `strategy: 'sequential'` (the default) — verify you haven't set `rarest`. |

### `electron/aether-electron-main.cjs`

- On `fetch-online-video` with a magnet: emit `"Connecting to peers…"` immediately.
- On `metadata`/`ready`: pick the playable file, `deselect` all + `select` that file, start the HTTP server on
  port 0, and send `{ url: 'http://127.0.0.1:' + port + '/' + fileIndex }` to the renderer **in the same tick**.
- Do not wait for, or send, any probe result before that URL. Emit a later `media-tracks-updated` IPC event
  if/when background analysis finishes (mirrors `wt-audio-metadata`).
- Player side: set `video.src` and `autoplay`, show a spinner until `loadedmetadata`, and populate the
  track/subtitle menus from `videoTracks` / `audioTracks` / `textTracks` in the `loadedmetadata` handler.
- On player close: destroy the server (`wt-stop-server` equivalent) and clear `video.src` + `video.load()`.

---

## Verification checklist (matching the reference behaviour)

1. `curl -I http://127.0.0.1:PORT/0` returns `200` with `Accept-Ranges: bytes` and the full `Content-Length`
   within ~100 ms of metadata, at 0 % downloaded.
2. `curl -r 0-1023` and `curl -r <length-4194304>-<length-1>` both return `206` and complete — the tail range
   must not require downloading the middle of the file.
3. Playback starts within a few seconds of metadata on a 5 GB+ torrent; `torrent.downloaded` at first frame
   should be single-digit MB, not GB.
4. Seek to 80 %: network activity shifts to the new offset within a second or two; the abandoned selection
   disappears (check `torrent._selections.length` stays small — it should not grow with every seek).
5. Track/subtitle menus populate from `loadedmetadata`, and any background probe result merges in later
   without interrupting playback.

---

## File-by-file reference index

| File | What to read it for |
|---|---|
| `webtorrent-desktop/src/renderer/webtorrent.js` | `startTorrenting`, `selectFiles`, `startServerFromReadyTorrent`, `stopServer`, 1 Hz progress |
| `webtorrent-desktop/src/renderer/controllers/playback-controller.js` | `openPlayer`, `startServer`, `updatePlayer`, `closePlayer`, resume logic |
| `webtorrent-desktop/src/renderer/pages/player-page.js` | `renderMedia`, `onLoadedMetadata`, track/volume/seek handling, unmount teardown |
| `webtorrent-desktop/src/renderer/lib/torrent-player.js` | `isPlayable` / `isVideo` / `isAudio` extension checks for picking the file |
| `webtorrent/lib/server.js` | `serveFile` — range parsing, 206, DLNA headers, lazy body |
| `webtorrent/lib/file.js` | `select`, `[Symbol.asyncIterator]`, `createReadStream`, `streamURL` |
| `webtorrent/lib/file-iterator.js` | The critical-window streaming picker (**the core of it all**) |
| `webtorrent/lib/torrent.js` | `_select` / `deselect` / `critical`, `_gcSelections`, `speedRanker`, sequential strategy |
