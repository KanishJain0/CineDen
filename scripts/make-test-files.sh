#!/usr/bin/env bash
# Regenerates the two M0 test files that ffmpeg made (PLAN §27 "Sample media").
#
# ffmpeg is a build-machine tool. The product never calls it and it is never shipped
# (§28.7). These bytes are gitignored — "Test Files/" — so a clean clone has the
# recipes, not the files.
#
# usage:
#   scripts/make-test-files.sh big     Test Files/big-1080p-4gb.mp4   (~5.3 GiB, ~25 min)
#                                      CINEDEN_SECONDS=10 makes a short smoke-test file
#   scripts/make-test-files.sh short   Test Files/avengers-8min.mp4   (~130 MB, ~1 min)
#   scripts/make-test-files.sh all
#
# The short file needs a real movie to cut from; pass its path in CINEDEN_SOURCE_MKV
# (default: the Avengers 1080p rip listed in PLAN §27). The long file is synthetic,
# so it needs nothing.
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p "Test Files"

SOURCE_MKV="${CINEDEN_SOURCE_MKV:-Test Files/The.Avengers.2012.1080p.10Bit.BRRip.Hindi.English.Esubs.Moviesmod.Com.mkv}"

command -v ffmpeg >/dev/null || { echo 'ffmpeg is not on PATH (PLAN §27: winget install Gyan.FFmpeg)' >&2; exit 1; }

# 20 minutes, 1080p30, H.264 Constrained Baseline + mono AAC, 38 Mbps, ~5,707,866,905
# bytes. The noise filter is what holds the bitrate up: undithered test patterns
# compress far below target and would make the file ~3 GiB instead of 5.3.
# -movflags +faststart puts moov at offset 36, so the file is served without a tail
# seek; past 4 GiB the encoder writes co64 instead of stco on its own (§28.7).
big() {
  local seconds="${CINEDEN_SECONDS:-1200}"   # CINEDEN_SECONDS=10 for a smoke test
  # A smoke test gets its own name: the real artifact is 25 minutes of encoding and must
  # never be clobbered by accident.
  local out="Test Files/big-1080p-4gb.mp4"
  [ "$seconds" = 1200 ] || out="Test Files/big-${seconds}s.mp4"
  guard "$out"
  echo "encoding $out ($seconds s)…"
  ffmpeg -hide_banner -y \
    -f lavfi -i "testsrc2=size=1920x1080:rate=30" \
    -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -t "$seconds" \
    -vf "noise=alls=14:allf=t+u" \
    -c:v libx264 -profile:v baseline -pix_fmt yuv420p \
    -b:v 36M -maxrate 36M -bufsize 76M \
    -c:a aac -b:a 128k -ac 1 \
    -movflags +faststart \
    "$out"
  verify "$out"
  echo
  echo "co64 vs stco — co64 appears only once the file passes 4 GiB:"
  printf '  co64=%s stco=%s\n' \
    "$(grep -c -a co64 "$out" || true)" "$(grep -c -a stco "$out" || true)"
}

# 8 minutes cut from the rip, 1080p (cropped to 1040 like the source), H.264 High +
# stereo AAC, 8-bit so the browser can decode it. §28.8 records why 10-bit HEVC is not
# a claim this file makes.
short() {
  local out="Test Files/avengers-8min.mp4"
  guard "$out"
  [ -f "$SOURCE_MKV" ] || { echo "no source movie at $SOURCE_MKV — set CINEDEN_SOURCE_MKV" >&2; exit 1; }
  echo "encoding $out from $SOURCE_MKV…"
  ffmpeg -hide_banner -y \
    -ss 480 -t 480 -i "$SOURCE_MKV" \
    -vf "scale=1920:1040" \
    -c:v libx264 -profile:v high -crf 22 -pix_fmt yuv420p \
    -c:a aac -b:a 192k -ac 2 \
    -movflags +faststart \
    "$out"
  verify "$out"
}

guard() {
  local out="$1"
  if [ -e "$out" ] && [ "${CINEDEN_FORCE:-0}" != "1" ]; then
    echo "refusing to overwrite $out — set CINEDEN_FORCE=1 if that is really what you want" >&2
    exit 1
  fi
}

verify() {
  echo
  echo "--- $1 ---"
  ffprobe -v error -show_entries format=duration,size,bit_rate \
    -show_entries stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,bit_rate \
    -of default=noprint_wrappers=1 "$1"
  echo "(expect big: 1200.000 s, ~38 Mbit/s, h264 baseline 1920x1080 30/1, aac 48000 mono)"
  echo "(expect short: 480 s, ~2.2 Mbit/s, h264 high 1920x1040 24000/1001, aac 48000 stereo)"
}

case "${1:-all}" in
  big)   big ;;
  short) short ;;
  all)   big; echo; short ;;
  *)     echo "usage: $0 [big|short|all]" >&2; exit 2 ;;
esac
