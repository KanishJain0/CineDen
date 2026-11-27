// §28.15 — do seats survive a long-hidden tab?
//
// Where: every tab in the room (host and both viewers), then hide all of them behind a
// fourth tab and leave the room idle. A hidden tab's timers are throttled to about once
// a minute after five minutes, which is exactly what the 90 s staleness window is sized
// against.
//
// Checks once a minute: is each name still in the room, and is the host's Start button
// still enabled. Intervals shorter than a minute are pointless while hidden — the timer
// is the thing being throttled.
//
// Figures this produced in M0 (§28.15): with all three room tabs hidden, all three names
// were still on the sofa on all three tabs at 0 s, 4 min 16 s and 7 min 50 s, with Start
// still enabled.
(() => {
  const NAMES = ['Sam', 'Kim', 'Alex']; // ← the names actually in the room
  const m0 = (window.__m0 = window.__m0 || { checks: [] });

  const startEnabled = () => {
    const button = [...document.querySelectorAll('button')].find((b) => /start/i.test(b.textContent || ''));
    return button ? !button.disabled : null;
  };

  // A seat, not a mention: the name has to be the whole text of a leaf element outside the
  // chat. A plain `innerText.includes(name)` also matches the name in a chat line, so a
  // vanished seat with a chat message would still read as present.
  const seatVisible = (name) =>
    [...document.querySelectorAll('body *')].some(
      (element) =>
        element.children.length === 0 &&
        element.textContent.trim() === name &&
        !element.closest('[class*="chat" i], [data-chat], form, textarea'),
    );

  m0.check = (label) => {
    const row = {
      label,
      at: new Date().toLocaleTimeString(),
      elapsedSeconds: Math.round(performance.now() / 1000),
      hidden: document.hidden ? 1 : 0,
      startEnabled: startEnabled(),
    };
    for (const name of NAMES) row[name] = seatVisible(name) ? 1 : 0;
    m0.checks.push(row);
    return row;
  };

  m0.report = () => {
    console.table(m0.checks);
    return m0.checks;
  };

  m0.check('t0');
  m0.timer = setInterval(() => m0.check('tick'), 60000);
  m0.stop = () => clearInterval(m0.timer);

  console.log('checkpoints every 60 s; call __m0.check("10 min") any time, __m0.report() for the table');
  return 'installed';
})();
