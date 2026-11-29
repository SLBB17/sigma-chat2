/* Sons trolls de Sigma Chat : tous sont synthétisés par le navigateur (Web Audio), aucun fichier audio à charger.
   Pour en ajouter un : ajoute une entrée dans SOUNDS ci-dessous ET son id dans SOUND_IDS en haut de server.js. */
const Sounds = (() => {
  let ctx = null, noiseBuf = null;
  const get = () => {
    if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ctx = new C(); }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  function tone(c, out, { type = 'sine', f0, f1 = f0, t = 0, d = 0.3, v = 0.6, vib = 0 }) {
    const o = c.createOscillator(), g = c.createGain(), t0 = c.currentTime + t;
    o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t0 + d);
    if (vib) {
      const l = c.createOscillator(), lg = c.createGain();
      l.frequency.value = vib; lg.gain.value = f0 * 0.04;
      l.connect(lg); lg.connect(o.frequency); l.start(t0); l.stop(t0 + d + 0.05);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + 0.02);
    g.gain.setValueAtTime(v, t0 + Math.max(0.03, d - 0.06));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    o.connect(g); g.connect(out); o.start(t0); o.stop(t0 + d + 0.05);
  }

  function noise(c, out, { t = 0, d = 0.15, v = 0.5, hp = 1000 }) {
    if (!noiseBuf) {
      noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const a = noiseBuf.getChannelData(0);
      for (let i = 0; i < a.length; i++) a[i] = Math.random() * 2 - 1;
    }
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t0 = c.currentTime + t;
    s.buffer = noiseBuf; s.loop = true;
    f.type = 'highpass'; f.frequency.value = hp;
    g.gain.setValueAtTime(v, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    s.connect(f); f.connect(g); g.connect(out); s.start(t0); s.stop(t0 + d + 0.05);
  }

  const lowpass = (c, out, hz) => { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = hz; f.connect(out); return f; };

  const SOUNDS = [
    { id: 'airhorn', icon: '📯', label: 'Klaxon', play: (c, o) => {
      [233, 466, 587, 698].forEach((f) => tone(c, o, { type: 'sawtooth', f0: f, d: 1.0, v: 0.25, vib: 6 }));
    } },
    { id: 'trombone', icon: '🎺', label: 'Trombone triste', play: (c, o) => {
      const f = lowpass(c, o, 1400);
      tone(c, f, { type: 'sawtooth', f0: 233, d: 0.45, v: 0.5, vib: 5 });
      tone(c, f, { type: 'sawtooth', f0: 220, t: 0.5, d: 0.45, v: 0.5, vib: 5 });
      tone(c, f, { type: 'sawtooth', f0: 208, t: 1.0, d: 0.45, v: 0.5, vib: 5 });
      tone(c, f, { type: 'sawtooth', f0: 196, f1: 140, t: 1.5, d: 1.1, v: 0.5, vib: 6 });
    } },
    { id: 'siren', icon: '🚨', label: 'Sirène', play: (c, o) => {
      for (let i = 0; i < 3; i++) {
        tone(c, o, { type: 'sine', f0: 600, f1: 1200, t: i * 0.9, d: 0.45, v: 0.5 });
        tone(c, o, { type: 'sine', f0: 1200, f1: 600, t: i * 0.9 + 0.45, d: 0.45, v: 0.5 });
      }
    } },
    { id: 'error', icon: '⚠️', label: 'Erreur', play: (c, o) => {
      tone(c, o, { type: 'square', f0: 880, d: 0.12, v: 0.3 });
      tone(c, o, { type: 'square', f0: 880, t: 0.2, d: 0.12, v: 0.3 });
      tone(c, o, { type: 'square', f0: 440, t: 0.42, d: 0.4, v: 0.3 });
    } },
    { id: 'ding', icon: '🏆', label: 'Victoire', play: (c, o) => {
      [523, 659, 784, 1047].forEach((f, i) => tone(c, o, { type: 'triangle', f0: f, t: i * 0.12, d: i === 3 ? 0.7 : 0.18, v: 0.5 }));
    } },
    { id: 'boing', icon: '🪀', label: 'Boing', play: (c, o) => {
      tone(c, o, { type: 'sine', f0: 150, f1: 700, d: 0.35, v: 0.6, vib: 25 });
      tone(c, o, { type: 'sine', f0: 700, f1: 200, t: 0.35, d: 0.3, v: 0.5, vib: 20 });
    } },
    { id: 'laser', icon: '👾', label: 'Laser', play: (c, o) => {
      for (let i = 0; i < 3; i++) tone(c, o, { type: 'sawtooth', f0: 1800, f1: 200, t: i * 0.22, d: 0.18, v: 0.3 });
    } },
    { id: 'rimshot', icon: '🥁', label: 'Ba-dum-tss', play: (c, o) => {
      tone(c, o, { type: 'sine', f0: 160, f1: 50, d: 0.15, v: 0.9 });
      noise(c, o, { t: 0.0, d: 0.12, v: 0.5, hp: 800 });
      noise(c, o, { t: 0.3, d: 0.12, v: 0.6, hp: 800 });
      noise(c, o, { t: 0.5, d: 0.9, v: 0.35, hp: 5000 });
    } },
    { id: 'prout', icon: '💨', label: 'Prout', play: (c, o) => {
      const f = lowpass(c, o, 450);
      tone(c, f, { type: 'sawtooth', f0: 120, f1: 70, d: 0.55, v: 0.9, vib: 28 });
      tone(c, f, { type: 'sawtooth', f0: 100, f1: 60, t: 0.6, d: 0.25, v: 0.9, vib: 30 });
    } },
    { id: 'alarm', icon: '⏰', label: 'Alarme', play: (c, o) => {
      for (let i = 0; i < 5; i++) tone(c, o, { type: 'square', f0: i % 2 ? 600 : 800, t: i * 0.22, d: 0.2, v: 0.25 });
    } }
  ];

  return {
    list: SOUNDS.map(({ id, icon, label }) => ({ id, icon, label })),
    unlock: () => get(),
    play(id) {
      const s = SOUNDS.find((x) => x.id === id), c = get();
      if (!s || !c) return;
      const out = c.createGain(); out.gain.value = 0.45; out.connect(c.destination);
      s.play(c, out);
    }
  };
})();
