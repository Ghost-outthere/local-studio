/* Voice: microphone recording -> 16 kHz WAV (for transcription), and read-aloud via the OS voices. */
'use strict';

const Voice = {
  rec: null,

  async start(onLevel) {
    const id = S.settings.micDevice;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
    const ctx = new AudioContext();
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const chunks = [];
    const r = { stream, ctx, src, proc, mute, chunks, rate: ctx.sampleRate, peak: 0, t0: Date.now() };
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(d));
      let p = 0;
      for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > p) p = a; }
      if (p > r.peak) r.peak = p;
      onLevel && onLevel(p);
    };
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    if (this.rec) this._close(this.rec); // one at a time: an older one would stay on with nobody to end it
    this.rec = r;
  },

  async _close(r) {
    try { r.proc.disconnect(); r.src.disconnect(); r.mute.disconnect(); } catch {}
    r.stream.getTracks().forEach((t) => t.stop());
    try { await r.ctx.close(); } catch {}
  },
  async stop() {
    const r = this.rec;
    this.rec = null;
    if (!r) return null;
    await this._close(r);
    const total = r.chunks.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const c of r.chunks) { all.set(c, o); o += c.length; }
    return { wav: this.encodeWav(all, r.rate), peak: r.peak, ms: Date.now() - r.t0 };
  },
  cancel() { const r = this.rec; this.rec = null; if (r) this._close(r); },

  // Float32 mono samples -> base64 of a 16 kHz, 16-bit PCM WAV file
  encodeWav(samples, rate) {
    const target = 16000;
    let data = samples;
    if (rate !== target) {
      const ratio = rate / target, n = Math.floor(samples.length / ratio);
      data = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const pos = i * ratio, i0 = Math.floor(pos), i1 = Math.min(i0 + 1, samples.length - 1), f = pos - i0;
        data[i] = samples[i0] * (1 - f) + samples[i1] * f;
      }
    }
    const buf = new ArrayBuffer(44 + data.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + data.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, target, true); v.setUint32(28, target * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, data.length * 2, true);
    for (let i = 0; i < data.length; i++) { const s = Math.max(-1, Math.min(1, data[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  },

  async devices() {
    try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { return []; }
  },
  explain(e) {
    const n = e && e.name;
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone found. Plug one in, or pick a different one in Settings → Voice.';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone access is blocked. Check Windows Settings → Privacy → Microphone and allow desktop apps.';
    return 'Could not start the microphone: ' + (e && e.message ? e.message : e);
  },
};

const Speech = {
  speakingText: null,
  clean(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' (code omitted) ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'link')
      .replace(/^#{1,6}\s*/gm, '').replace(/[*_~>|]/g, '').replace(/^\s*[-+]\s+/gm, '')
      .replace(/\s+/g, ' ').trim();
  },
  voices() { return speechSynthesis.getVoices(); },
  speak(text, onEnd) {
    this.stop();
    const t = this.clean(text);
    if (!t) { onEnd && onEnd(); return; }
    const u = new SpeechSynthesisUtterance(t);
    const v = this.voices().find((x) => x.name === S.settings.ttsVoice);
    if (v) u.voice = v;
    u.rate = S.settings.ttsRate || 1;
    this.speakingText = text;
    u.onend = u.onerror = () => { if (this.speakingText === text) this.speakingText = null; onEnd && onEnd(); };
    speechSynthesis.speak(u);
  },
  stop() { this.speakingText = null; speechSynthesis.cancel(); },
};
