// ═══════════════════════════════════════════════════════════════════════════════
// core/trackManager.js — Track Manager with Live Seamless Switching Support
// ═══════════════════════════════════════════════════════════════════════════════

class TrackManager {
  constructor(tracks = []) {
    this.tracks = [];
    this.pools = {
      video: [],
      audio: [],
      subtitle: [],
      other: []
    };
    this.current = {
      video: null,
      audio: null,
      subtitle: null
    };
    this.listeners = new Set();
    this.setTracks(tracks);
  }

  setTracks(tracks = []) {
    this.tracks = Array.isArray(tracks) ? [...tracks] : [];

    const IMAGE_BASED_SUBTITLE_CODECS = new Set([
      'hdmv_pgs_subtitle', 'pgs', 'dvd_subtitle', 'dvdsub', 'xsub', 'vobsub'
    ]);

    this.pools = {
      video: this.tracks.filter((t) => t.type === 'video').map((t, idx) => ({ ...t, trackNumber: t.trackNumber || (idx + 1) })),
      audio: this.tracks.filter((t) => t.type === 'audio').map((t, idx) => ({ ...t, trackNumber: t.trackNumber || (idx + 1) })),
      subtitle: this.tracks.filter((t) => t.type === 'subtitle').map((t, idx) => {
        const codec = String(t.codec || '').toLowerCase();
        const isImageBased = IMAGE_BASED_SUBTITLE_CODECS.has(codec);
        return {
          ...t,
          trackNumber: t.trackNumber || (idx + 1),
          isImageBased,
          renderMode: isImageBased ? 'canvas_overlay' : 'text_track',
          requiresImageSequence: isImageBased
        };
      }),
      other: this.tracks.filter((t) => !['video', 'audio', 'subtitle'].includes(t.type))
    };

    const firstVideo = this.pools.video.find((t) => Number(t?.disposition?.default || 0) === 1) || this.pools.video[0];
    const firstAudio = this.pools.audio.find((t) => Number(t?.disposition?.default || 0) === 1) || this.pools.audio[0];
    const nonForcedSubs = this.pools.subtitle.filter((t) => {
      const isForced = Number(t?.disposition?.forced || 0) === 1 || /forced/i.test(String(t?.title || ''));
      return !isForced;
    });
    const subPool = nonForcedSubs.length > 0 ? nonForcedSubs : this.pools.subtitle;
    const firstSubtitle = subPool.find((t) => Number(t?.disposition?.default || 0) === 1) || subPool[0] || null;

    this.current = {
      video: firstVideo != null ? Number(firstVideo.index) : null,
      audio: firstAudio != null ? Number(firstAudio.index) : null,
      subtitle: firstSubtitle != null ? Number(firstSubtitle.index) : null
    };

    this._notifyChange({ action: 'setTracks', current: this.getCurrentSelection() });
  }

  getTracks(type = null) {
    if (!type) {
      return [...this.tracks];
    }
    return [...(this.pools[type] || [])];
  }

  getCurrentSelection() {
    return { ...this.current };
  }

  findTrack(type, requestedIndex) {
    if (requestedIndex == null) return null;
    const numeric = Number(requestedIndex);
    const pool = this.pools[type] || this.tracks.filter((t) => t.type === type);

    return (
      pool.find((t) => Number(t.index) === numeric) ||
      pool.find((t) => Number(t.trackNumber) === numeric) ||
      null
    );
  }

  selectTrack(type, index) {
    if (!['video', 'audio', 'subtitle'].includes(type)) {
      throw new Error(`Unsupported track type: ${type}`);
    }

    const track = this.findTrack(type, index);
    if (!track) {
      throw new Error(`Track not found for type=${type}, index=${index}`);
    }

    const previousIndex = this.current[type];
    const selectedIndex = Number(track.index);
    this.current[type] = selectedIndex;

    const changeEvent = {
      type,
      requestedIndex: Number(index),
      selectedIndex,
      previousIndex,
      track,
      isSeamless: type === 'subtitle' || (type === 'audio' && previousIndex !== selectedIndex)
    };

    this._notifyChange(changeEvent);
    return changeEvent;
  }

  disableTrack(type) {
    if (!['video', 'audio', 'subtitle'].includes(type)) {
      throw new Error(`Unsupported track type: ${type}`);
    }

    const previousIndex = this.current[type];
    this.current[type] = null;

    const changeEvent = {
      type,
      disabled: true,
      previousIndex,
      selectedIndex: null,
      track: null
    };

    this._notifyChange(changeEvent);
    return changeEvent;
  }

  /**
   * Helper to construct FFmpeg stream mapping arguments for the current selection.
   */
  getFfmpegStreamMaps() {
    const maps = [];
    if (this.current.video != null) {
      maps.push('-map', `0:${this.current.video}`);
    }
    if (this.current.audio != null) {
      maps.push('-map', `0:${this.current.audio}`);
    }
    return maps;
  }

  onChange(callback) {
    if (typeof callback === 'function') {
      this.listeners.add(callback);
      return () => this.listeners.delete(callback);
    }
    return () => {};
  }

  _notifyChange(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error('[TrackManager] Listener error:', err);
      }
    }
  }
}

module.exports = TrackManager;
