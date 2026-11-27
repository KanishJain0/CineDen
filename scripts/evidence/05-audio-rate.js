// §28.14 — the 20-minute run: does the audio clock keep up with the media clock?
//
// Where: one tab per run (the host, then a viewer), from the first second of
// big-1080p-4gb.mp4 to "That's the end." ~20 minutes. Leave the tab visible; a hidden
// tab suspends the media element and the sample is worthless (§28.4).
//
// The browser exposes no audio clock, only decoded bytes, so this bounds the audio RATE,
// not lip-sync: a constant A/V offset would be invisible here, and §28.14 says so.
//
// The file's audio stream is AAC mono 48 kHz at 127,964 b/s = 15,995.5 bytes per second
// of media. `rate` is decoded bytes divided by that, divided by media seconds advanced.
// Re-read that nominal rate from the container with ffprobe before measuring a different
// file (§28.18 did exactly this), and set it here with `__m0.nominal(bytesPerSecond)`.
//
// Figures this produced in M0 (§28.14): host 1.00004× over 120 samples (+0.053 s of
// accumulated audio across 19.8 min, every 10 s window 0.997–1.0026); viewer 1.0006×
// over 119 samples, the whole excess from one 10 s window at t≈1010 s decoding 1.068×.
// The viewer's own audio sat ~2.5 s of decode-ahead from its playhead — buffering, not
// drift.
(() => {
  const m0 = (window.__m0 = window.__m0 || { windows: [], samples: 0, paused: 0 });
  // 127,964 b/s ÷ 8 from the file that run used. Re-read it from the container before
  // comparing a different file: ffprobe → stream=aac bit_rate. `__m0.nominal(bytesPerSec)`
  // overrides it.
  m0.bytesPerSecond = 15995.5;
  m0.nominal = (bytesPerSecond) => {
    m0.bytesPerSecond = bytesPerSecond;
    return `nominal now ${bytesPerSecond} B/s`;
  };

  const video = () => document.querySelector('video');
  const audioBytes = (v) => v.webkitAudioDecodedByteCount ?? null;

  m0.start = (everyMs = 10000) => {
    clearInterval(m0.timer);
    m0.windows.length = 0;
    m0.samples = 0;
    m0.paused = 0;

    let previous = null;
    m0.timer = setInterval(() => {
      const v = video();
      if (!v) return;
      const bytes = audioBytes(v);
      if (bytes === null) {
        console.log('this browser does not expose webkitAudioDecodedByteCount');
        clearInterval(m0.timer);
        return;
      }
      const now = { at: performance.now(), time: v.currentTime, bytes, paused: v.paused };
      m0.samples += 1;
      if (now.paused) m0.paused += 1;
      if (previous && now.time > previous.time) {
        const mediaSeconds = now.time - previous.time;
        const audioSeconds = (now.bytes - previous.bytes) / m0.bytesPerSecond;
        m0.windows.push({
          atSeconds: Math.round(now.time),
          mediaSeconds: Math.round(mediaSeconds * 1000) / 1000,
          rate: Math.round((audioSeconds / mediaSeconds) * 10000) / 10000,
          // A window that starts or ends paused carries the decode that happened during the
          // pause, which would read as a huge rate. Both ends have to be playing.
          paused: now.paused || previous.paused ? 1 : 0,
        });
      }
      previous = now;
    }, everyMs);
    return `sampling every ${everyMs} ms — call __m0.report() when the movie ends`;
  };

  m0.report = () => {
    clearInterval(m0.timer);
    const rows = m0.windows.filter((w) => !w.paused);
    if (!rows.length) return 'no unpaused windows recorded';
    const mediaSeconds = rows.reduce((sum, w) => sum + w.mediaSeconds, 0);
    const audioSeconds = rows.reduce((sum, w) => sum + w.mediaSeconds * w.rate, 0);
    const overall = audioSeconds / mediaSeconds;
    const rates = rows.map((w) => w.rate).sort((a, b) => a - b);
    const out = {
      samples: m0.samples,
      pausedSamples: m0.paused,
      droppedPausedWindows: m0.windows.length - rows.length,
      nominalBytesPerSecond: m0.bytesPerSecond,
      windows: rows.length,
      mediaSeconds: Math.round(mediaSeconds * 10) / 10,
      audioRate: Math.round(overall * 100000) / 100000,
      driftSeconds: Math.round((audioSeconds - mediaSeconds) * 1000) / 1000,
      windowRange: `${rates[0]}–${rates[rates.length - 1]}`,
      // The first window always reads high: the element decodes ahead before it starts playing.
      firstWindow: rows[0],
      worstWindows: rows.filter((w) => Math.abs(w.rate - 1) > 0.02),
    };
    console.table(out);
    return out;
  };

  m0.start();
  return 'sampling every 10 s — call __m0.report() at the end';
})();
