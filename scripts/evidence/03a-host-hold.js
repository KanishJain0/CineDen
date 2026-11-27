// §28.12 — the host stops the movie for a viewer with nothing to play, and resumes when
// the viewer is ready or after 3 s of patience.
//
// Where: the HOST tab, before playback starts. Pair it with 03b-viewer-dry.js in a
// viewer tab.
//
// Logs every pause and play with the playhead and whatever the player is saying
// ("Waiting for Sam."), then `__m0.report()` prints each hold with its duration. A hold whose
// `bannerWhenPaused` is empty is not a buffering hold — the host paused, or the movie ended.
// Count only the holds that name a viewer.
//
// Figures this produced in M0 (§28.12): the host held at 15.51 s for 4.8 s, naming Sam
// then Kim, and resumed at 15.68 s; a viewer forced 40 s past its buffer paused the host
// on the next 500 ms report.
(() => {
  const m0 = (window.__m0 = window.__m0 || { holds: [], events: [] });
  const video = () => document.querySelector('video');
  const banner = () => {
    const match = document.body.innerText.match(/Waiting for [A-Za-z0-9 _-]+/);
    return match ? match[0] : '';
  };

  const stamp = () => Date.now();

  m0.onPause = () => {
    const v = video();
    if (!v) return;
    m0.events.push({ at: stamp(), kind: 'pause', time: Math.round(v.currentTime * 1000) / 1000, banner: banner() });
  };
  m0.onPlay = () => {
    const v = video();
    if (!v) return;
    m0.events.push({ at: stamp(), kind: 'play', time: Math.round(v.currentTime * 1000) / 1000, banner: banner() });
  };

  m0.bind = () => {
    const v = video();
    if (!v) return 'no video element yet — run this once the player is on screen';
    v.addEventListener('pause', m0.onPause);
    v.addEventListener('play', m0.onPlay);
    return 'bound';
  };

  m0.report = () => {
    const holds = [];
    let open = null;
    for (const event of m0.events) {
      if (event.kind === 'pause') {
        open = event;
      } else if (event.kind === 'play' && open) {
        holds.push({
          heldAtSeconds: open.time,
          seconds: Math.round((event.at - open.at) / 100) / 10,
          bannerWhenPaused: open.banner,
          resumedAtSeconds: event.time,
        });
        open = null;
      }
    }
    console.table(holds);
    if (open) console.log('still holding at', open.time, open.banner);
    return holds;
  };

  m0.reset = () => {
    m0.events.length = 0;
  };

  m0.bind();
  return 'installed — call __m0.report() after the movie has started';
})();
