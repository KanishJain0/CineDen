// §28.1 — the Service Worker serves 8 MiB windows, so memory stays flat.
//
// Where: the HOST tab, after the companion is connected and the movie is playing.
// Paste the whole file into the DevTools console (or run it through preview_evaluate).
//
// Records once a second: JS heap, the media element's buffered seconds, and the bytes
// the page has fetched. `report()` prints the startup window and the steady window.
//
// Figures this produced in M0 (§28.1): 432 MB heap / 421 MB received for a 1.03 GB file
// before the window cap; after it, 23 MB at playback start and 3–19 MB during steady
// playback.
(() => {
  const m0 = (window.__m0 = { samples: [], started: performance.now() });

  const bufferedSeconds = (video) => {
    if (!video || !video.buffered.length) return 0;
    let total = 0;
    for (let i = 0; i < video.buffered.length; i += 1) {
      total += video.buffered.end(i) - video.buffered.start(i);
    }
    return Math.round(total * 10) / 10;
  };

  // Every resource entry, not only the ones whose URL looks like media: the Service Worker
  // answers the element's window requests under whatever path the build chose, and Resource
  // Timing is the only place the page can see them. If this stays at 0 while `buffered`
  // grows, the build serves media in a way Resource Timing cannot see (an MSE/blob source is
  // the usual reason) — the heap figure is then the one to read, and report() says so.
  const receivedBytes = () =>
    performance.getEntriesByType('resource').reduce(
      (sum, entry) => sum + (entry.transferSize || entry.encodedBodySize || 0),
      0,
    );

  m0.timer = setInterval(() => {
    const video = document.querySelector('video');
    m0.samples.push({
      at: Math.round(performance.now() - m0.started),
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      buffered: bufferedSeconds(video),
      receivedMB: Math.round(receivedBytes() / 1048576),
      time: video ? Math.round(video.currentTime * 10) / 10 : null,
    });
  }, 1000);

  const window12 = (from, to) => {
    const rows = m0.samples.filter((s) => s.at >= from && s.at < to);
    if (!rows.length) return null;
    const heaps = rows.map((s) => s.heapMB).filter((v) => v !== null);
    const received = rows.map((s) => s.receivedMB);
    return {
      seconds: rows.length,
      heapMB: heaps.length ? `${Math.min(...heaps)}–${Math.max(...heaps)}` : 'n/a',
      receivedMB: `${Math.min(...received)}–${Math.max(...received)}`,
    };
  };

  m0.report = () => {
    const out = {
      startup: window12(0, 15),
      steady: window12(60, 10 ** 9),
      last: m0.samples[m0.samples.length - 1] || null,
    };
    console.table(out);
    const last = out.last;
    if (last && last.receivedMB === 0 && last.time > 0) {
      console.warn(
        'Resource Timing saw no transfers although the movie is playing — read the heap column only.',
      );
    }
    return out;
  };

  m0.stop = () => clearInterval(m0.timer);
  console.log('sampling every 1 s; call __m0.report() after a minute or two, __m0.stop() to end');
  return 'installed';
})();
