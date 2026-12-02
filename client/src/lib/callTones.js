/**
 * Call tones generated with Web Audio (no audio files):
 *  - startRingtone(): incoming call — two short double-beeps every 3 s, plus
 *    vibration on phones that support it
 *  - startRingback(): outgoing call — 450 Hz, 1.5 s on / 4 s cycle
 * Browsers may block audio until the user has interacted with the page; then
 * only the on-screen call UI (and vibration) is shown.
 */
let ctx = null;
let timer = null;

function audio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    ctx = ctx || new Ctx();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

function beep(freqs, ms, volume) {
  const c = audio();
  if (!c) return;
  const gain = c.createGain();
  gain.gain.value = volume;
  gain.connect(c.destination);
  const end = c.currentTime + ms / 1000;
  for (const f of freqs) {
    const osc = c.createOscillator();
    osc.frequency.value = f;
    osc.connect(gain);
    osc.start();
    osc.stop(end);
  }
}

function vibrate(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* not supported */ }
}

export function startRingtone() {
  stopTones();
  const ring = () => {
    beep([880, 1108], 350, 0.08);
    setTimeout(() => beep([880, 1108], 350, 0.08), 550);
    vibrate([400, 200, 400]);
  };
  ring();
  timer = setInterval(ring, 3000);
}

export function startRingback() {
  stopTones();
  const tone = () => beep([450], 1500, 0.05);
  tone();
  timer = setInterval(tone, 4000);
}

export function stopTones() {
  clearInterval(timer);
  timer = null;
  vibrate(0);
}
