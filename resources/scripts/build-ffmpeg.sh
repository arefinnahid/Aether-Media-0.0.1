#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════
# Aether Media — Custom FFmpeg/FFprobe Build Script
# ═══════════════════════════════════════════════════════════════════════
#
# This script documents the exact ./configure flags needed to build
# a minimal FFmpeg tailored to Aether Media's codec and filter matrix.
#
# Run in MSYS2 (mingw64) or WSL with cross-compilation toolchain.
#
# Prerequisites:
#   pacman -S mingw-w64-x86_64-{gcc,yasm,nasm,pkg-config}
#   pacman -S mingw-w64-x86_64-{x264,x265,libvpx,aom,opus,lame,libass}
#   pacman -S mingw-w64-x86_64-{freetype,fribidi,harfbuzz,fontconfig}
#   pacman -S mingw-w64-x86_64-{libvorbis,flac,xvid}
#
# Usage:
#   bash resources/scripts/build-ffmpeg.sh [--prefix /path/to/output]
# ═══════════════════════════════════════════════════════════════════════

set -euo pipefail

PREFIX="${1:-$(pwd)/ffmpeg-custom}"

echo "═══════════════════════════════════════════════════════════════"
echo " Aether Media — Custom FFmpeg Build"
echo " Output: ${PREFIX}"
echo "═══════════════════════════════════════════════════════════════"

# Clone FFmpeg source (if not already present)
if [ ! -d "ffmpeg-src" ]; then
  echo "[1/4] Cloning FFmpeg source..."
  git clone --depth 1 https://git.ffmpeg.org/ffmpeg.git ffmpeg-src
else
  echo "[1/4] FFmpeg source already exists, skipping clone."
fi

cd ffmpeg-src

echo "[2/4] Configuring FFmpeg with Aether Media codec matrix..."

# ── Configure ────────────────────────────────────────────────────────
#
# RATIONALE: Every --enable/--disable flag below is mapped directly
# to the codec and filter requirements of renderer/media-encoder.tsx,
# electron/local-media-demuxer.cjs, electron/torrent-stream-main.cjs,
# and electron/aether-electron-main.cjs.
#
# ═══════════════════════════════════════════════════════════════════════

CONFIG_FLAGS=(
  --prefix="${PREFIX}"
  --enable-gpl
  --enable-version3
  --enable-static
  --disable-shared
  --disable-debug
  --disable-doc
  --disable-htmlpages
  --disable-manpages
  --disable-podpages
  --disable-txtpages

  --disable-autodetect
  --disable-w32threads
  --enable-pthreads

  # ── Programs ─────────────────────────────────────────────────────
  --enable-ffmpeg
  --enable-ffprobe
  --disable-ffplay

  # ── Video Encoders (from VIDEO_CODECS in media-encoder.tsx) ──────
  --enable-libx264
  --enable-libx265
  --enable-libvpx
  --enable-libaom
  --enable-libxvid
  # prores_ks, dnxhd, ffv1, gif — built-in encoders, no external lib

  # ── Audio Encoders (from AUDIO_CODECS in media-encoder.tsx) ──────
  --enable-libmp3lame
  --enable-libopus
  --enable-libvorbis
  # aac, flac, ac3, eac3, pcm_s16le, alac — built-in encoders

  # ── Subtitle Processing (burn-in via -vf subtitles=) ─────────────
  --enable-libass
  --enable-libfreetype
  --enable-libfribidi
  --enable-libharfbuzz
  --enable-fontconfig

  # ── Hardware Acceleration (Windows) ──────────────────────────────
  --enable-amf
  --enable-ffnvcodec
  --enable-nvenc
  --enable-nvdec
  --enable-cuvid
  --enable-cuda-llvm
  --enable-libvpl
  --enable-dxva2
  --enable-d3d11va
  --enable-d3d12va
  --enable-mediafoundation

  # ── Essential System Libraries ───────────────────────────────────
  --enable-iconv
  --enable-zlib
  --enable-bzlib
  --enable-lzma
  --enable-gnutls

  # ── DISABLE unused libraries (saves ~50+ MB) ────────────────────
  # These were in the gyan.dev essentials build but are NOT used by
  # any Aether Media module:
  --disable-libvmaf
  --disable-libvidstab
  --disable-libgme
  --disable-libopenmpt
  --disable-libopencore-amrwb
  --disable-libopencore-amrnb
  --disable-libvo-amrwbenc
  --disable-libgsm
  --disable-libspeex
  --disable-librubberband
  --disable-libtheora
  --disable-libwebp
  --disable-libopenjpeg
  --disable-libsrt
  --disable-libssh
  --disable-libzmq
  --disable-libxml2
  --disable-openal
  --disable-sdl2
  --disable-avisynth
  --disable-cairo
  --disable-vaapi

  # ── Disable unused components ────────────────────────────────────
  --disable-devices
  --disable-indevs
  --disable-outdevs

  # ── Strip ────────────────────────────────────────────────────────
  --extra-cflags="-O2 -march=x86-64-v2"
  --extra-ldflags="-s"
)

./configure "${CONFIG_FLAGS[@]}"

echo "[3/4] Building FFmpeg..."
make -j$(nproc)

echo "[4/4] Installing to ${PREFIX}..."
make install

echo ""
echo "═══════════════════════════════════════════════════════════════"
echo " Build complete!"
echo " ffmpeg:  ${PREFIX}/bin/ffmpeg.exe"
echo " ffprobe: ${PREFIX}/bin/ffprobe.exe"
echo ""
echo " Copy these to your project's bin/ directory:"
echo "   cp ${PREFIX}/bin/ffmpeg.exe  bin/ffmpeg.exe"
echo "   cp ${PREFIX}/bin/ffprobe.exe bin/ffprobe.exe"
echo "═══════════════════════════════════════════════════════════════"

# ── Quick Codec Verification ──────────────────────────────────────────
echo ""
echo "Verifying required codecs..."
FFMPEG="${PREFIX}/bin/ffmpeg.exe"

REQUIRED_ENCODERS="libx264 libx265 libvpx_vp9 libaom_av1 libxvid prores_ks dnxhd ffv1 gif aac libmp3lame libopus flac ac3 pcm_s16le alac"
REQUIRED_FILTERS="scale crop pad fps aresample volume channelmap subtitles ass palettegen paletteuse"

MISSING=0
for enc in $REQUIRED_ENCODERS; do
  if ! "$FFMPEG" -hide_banner -encoders 2>/dev/null | grep -q " $enc "; then
    echo "  ✗ MISSING encoder: $enc"
    MISSING=$((MISSING + 1))
  fi
done

for filt in $REQUIRED_FILTERS; do
  if ! "$FFMPEG" -hide_banner -filters 2>/dev/null | grep -q " $filt "; then
    echo "  ✗ MISSING filter: $filt"
    MISSING=$((MISSING + 1))
  fi
done

if [ $MISSING -eq 0 ]; then
  echo "  ✓ All required encoders and filters present."
else
  echo "  ⚠ $MISSING required component(s) missing!"
  exit 1
fi
