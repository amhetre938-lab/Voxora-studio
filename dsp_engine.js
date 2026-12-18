(function (root) {
  "use strict";

  const WORKLET_CODE = `
    class VoxoraLiveProcessor extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'subAmount', defaultValue: 0.25, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'warmth',    defaultValue: 0.35, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'bypass',    defaultValue: 0,    minValue: 0, maxValue: 1, automationRate: 'k-rate' }
        ];
      }
      constructor() {
        super();
        const sr = sampleRate || 44100;
        this.laLen = Math.max(32, Math.round(sr * 0.005));
        this.delayBuf = new Float32Array(this.laLen);
        this.writeIdx = 0; this.limGain = 1.0;
        this.limRel = Math.exp(-1 / (sr * 0.06)); this.limAtk = 1 / this.laLen;
        this.bpLow = 0; this.bpHigh = 0; this.prevSign = 1; this.subFlip = 1;
        this.subEnv = 0; this.subLp1 = 0; this.subLp2 = 0;
        this.cLow = 1 - Math.exp(-2 * Math.PI * 105 / sr);
        this.cHigh = 1 - Math.exp(-2 * Math.PI * 240 / sr);
        this.cSubLp = 1 - Math.exp(-2 * Math.PI * 115 / sr);
      }
      process(inputs, outputs, parameters) {
        const inp = inputs[0] && inputs[0][0], out = outputs[0] && outputs[0][0];
        if (!inp || !out) return true;
        const bypass = parameters.bypass[0] > 0.5, subAmt = parameters.subAmount[0], warmth = parameters.warmth[0];
        const drive = 1 + warmth * 3.0, norm = Math.tanh(drive), ceil = 0.94;
        for (let i = 0; i < inp.length; i++) {
          const x = inp[i];
          if (bypass) { out[i] = x; continue; }
          let y = x;
          if (subAmt > 0.01) {
            this.bpLow += this.cLow * (x - this.bpLow);
            this.bpHigh += this.cHigh * (x - this.bpHigh);
            const band = this.bpHigh - this.bpLow, sign = band >= 0 ? 1 : -1;
            if (sign > 0 && this.prevSign <= 0) this.subFlip = -this.subFlip;
            this.prevSign = sign;
            const ab = Math.abs(band);
            this.subEnv = ab > this.subEnv ? this.subEnv * 0.85 + ab * 0.15 : this.subEnv * 0.994 + ab * 0.006;
            const subRaw = this.subFlip * this.subEnv;
            this.subLp1 += this.cSubLp * (subRaw - this.subLp1);
            this.subLp2 += this.cSubLp * (this.subLp1 - this.subLp2);
            y = x + this.subLp2 * (subAmt * 0.85);
          }
          if (warmth > 0.01) {
            const sat = Math.tanh(y * drive) / norm;
            y = y * (1 - warmth * 0.35) + sat * (warmth * 0.38);
          }
          const delayed = this.delayBuf[this.writeIdx];
          this.delayBuf[this.writeIdx] = y;
          this.writeIdx = (this.writeIdx + 1) % this.laLen;
          const peak = Math.abs(y), reqGain = peak > ceil ? (ceil / peak) : 1.0;
          if (reqGain < this.limGain) this.limGain += (reqGain - this.limGain) * Math.min(1, this.limAtk * 4);
          else this.limGain = this.limGain * this.limRel + reqGain * (1 - this.limRel);
          out[i] = Math.max(-0.97, Math.min(0.97, delayed * this.limGain));
        }
        return true;
      }
    }
    registerProcessor('voxora-live-processor', VoxoraLiveProcessor);
  `;

  function buildWorkerSource() {
    return `
      "use strict";
      function fft(re, im, inverse) {
        const n = re.length;
        for (let i = 1, j = 0; i < n; i++) {
          let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
          if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
        }
        for (let len = 2; len <= n; len <<= 1) {
          const ang = (inverse ? 2 : -2) * Math.PI / len, wLenR = Math.cos(ang), wLenI = Math.sin(ang);
          for (let i = 0; i < n; i += len) {
            let wR = 1, wI = 0; const half = len >> 1;
            for (let j = 0; j < half; j++) {
              const uR = re[i + j], uI = im[i + j];
              const vR = re[i + j + half] * wR - im[i + j + half] * wI;
              const vI = re[i + j + half] * wI + im[i + j + half] * wR;
              re[i + j] = uR + vR; im[i + j] = uI + vI;
              re[i + j + half] = uR - vR; im[i + j + half] = uI - vI;
              const nextR = wR * wLenR - wI * wLenI; wI = wR * wLenI + wI * wLenR; wR = nextR;
            }
          }
        }
        if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
      }
      function spectralSubtract(samples, sr, strength) {
        if (strength <= 0.03 || samples.length < 2048) return samples;
        const N = 1024, hop = 512, half = (N >> 1) + 1, win = new Float32Array(N);
        for (let i = 0; i < N; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
        const numFrames = Math.floor((samples.length - N) / hop) + 1;
        if (numFrames < 6) return samples;
        const energies = new Float32Array(numFrames), indices = new Int32Array(numFrames);
        for (let f = 0; f < numFrames; f++) {
          let e = 0, off = f * hop;
          for (let i = 0; i < N; i += 4) { const v = samples[off + i]; e += v * v; }
          energies[f] = e; indices[f] = f;
        }
        const sortedIdx = Array.from(indices).sort((a, b) => energies[a] - energies[b]);
        const noiseFrames = Math.max(3, Math.min(28, Math.floor(numFrames * 0.12)));
        const noiseMag = new Float32Array(half), re = new Float32Array(N), im = new Float32Array(N);
        for (let k = 0; k < noiseFrames; k++) {
          const off = sortedIdx[k] * hop;
          for (let i = 0; i < N; i++) { re[i] = samples[off + i] * win[i]; im[i] = 0; }
          fft(re, im, false);
          for (let b = 0; b < half; b++) noiseMag[b] += Math.hypot(re[b], im[b]);
        }
        for (let b = 0; b < half; b++) noiseMag[b] /= noiseFrames;
        const out = new Float32Array(samples.length), norm = new Float32Array(samples.length);
        const alpha = 1.1 + strength * 2.1, floor = Math.max(0.08, 0.32 - strength * 0.22);
        const prevGain = new Float32Array(half).fill(1.0);
        for (let f = 0; f < numFrames; f++) {
          const off = f * hop;
          for (let i = 0; i < N; i++) { re[i] = samples[off + i] * win[i]; im[i] = 0; }
          fft(re, im, false);
          for (let b = 0; b < half; b++) {
            const mag = Math.hypot(re[b], im[b]);
            const cleanMag = Math.max(mag * floor, mag - alpha * noiseMag[b]);
            let g = mag > 1e-7 ? (cleanMag / mag) : floor;
            g = prevGain[b] * 0.35 + g * 0.65; prevGain[b] = g;
            re[b] *= g; im[b] *= g;
            if (b > 0 && b < N >> 1) { re[N - b] *= g; im[N - b] *= g; }
          }
          fft(re, im, true);
          for (let i = 0; i < N; i++) { out[off + i] += re[i] * win[i]; norm[off + i] += win[i] * win[i]; }
        }
        for (let i = 0; i < samples.length; i++) out[i] = norm[i] > 1e-4 ? (out[i] / norm[i]) : samples[i];
        return out;
      }
      function adaptiveGate(samples, sr, strength) {
        if (strength <= 0.03) return samples;
        const fl = Math.floor(sr * 0.02), list = [];
        for (let i = 0; i < samples.length; i += fl) {
          let sq = 0, n = Math.min(fl, samples.length - i);
          for (let j = 0; j < n; j++) sq += samples[i + j] * samples[i + j];
          list.push(Math.sqrt(sq / n));
        }
        const nf = list.sort((a, b) => a - b)[Math.floor(list.length * 0.14)] || 0.004;
        const th = Math.min(0.075, Math.max(0.01, nf * (1.7 + strength * 1.3))), minG = 1 - strength * 0.82;
        const out = new Float32Array(samples.length), atk = 1 / (sr * 0.008), rel = 1 / (sr * 0.15), hLen = Math.floor(sr * 0.09);
        let env = 0, g = 1, hold = 0;
        for (let i = 0; i < samples.length; i++) {
          const a = Math.abs(samples[i]);
          env = a > env ? env * 0.92 + a * 0.08 : env * 0.996 + a * 0.004;
          let tg = minG; if (env >= th) { tg = 1; hold = hLen; } else if (hold > 0) { tg = 1; hold--; }
          g += tg > g ? Math.min(tg - g, atk) : Math.max(tg - g, -rel);
          out[i] = samples[i] * g;
        }
        return out;
      }
      function applySubHarmonic(samples, sr, amount) {
        if (amount <= 0.01) return samples;
        const out = new Float32Array(samples.length);
        const cLow = 1 - Math.exp(-2 * Math.PI * 105 / sr), cHigh = 1 - Math.exp(-2 * Math.PI * 240 / sr), cSubLp = 1 - Math.exp(-2 * Math.PI * 115 / sr);
        let bpLow = 0, bpHigh = 0, prevSign = 1, subFlip = 1, env = 0, lp1 = 0, lp2 = 0;
        for (let i = 0; i < samples.length; i++) {
          const x = samples[i];
          bpLow += cLow * (x - bpLow); bpHigh += cHigh * (x - bpHigh);
          const band = bpHigh - bpLow, sign = band >= 0 ? 1 : -1;
          if (sign > 0 && prevSign <= 0) subFlip = -subFlip;
          prevSign = sign;
          const ab = Math.abs(band);
          env = ab > env ? env * 0.85 + ab * 0.15 : env * 0.994 + ab * 0.006;
          const subRaw = subFlip * env;
          lp1 += cSubLp * (subRaw - lp1); lp2 += cSubLp * (lp1 - lp2);
          out[i] = x + lp2 * (amount * 0.85);
        }
        return out;
      }
      function trimLongSilences(samples, sr) {
        const win = Math.floor(sr * 0.02), maxSilent = 12, segs = []; let sc = 0, afterCut = false;
        for (let i = 0; i < samples.length; i += win) {
          const end = Math.min(samples.length, i + win); let pk = 0;
          for (let j = i; j < end; j++) { const a = Math.abs(samples[j]); if (a > pk) pk = a; }
          if (pk < 0.016) { sc++; if (sc <= maxSilent) { segs.push([i, end, afterCut]); afterCut = false; } else afterCut = true; }
          else { sc = 0; segs.push([i, end, afterCut]); afterCut = false; }
        }
        let tot = 0; for (let i = 0; i < segs.length; i++) tot += segs[i][1] - segs[i][0];
        if (tot < sr * 0.3) return { samples, savedSec: 0 };
        const out = new Float32Array(tot), ramp = Math.min(200, Math.floor(win * 0.25)); let off = 0;
        for (let i = 0; i < segs.length; i++) {
          const [st, en, cut] = segs[i]; out.set(samples.subarray(st, en), off);
          if (cut && off > ramp) for (let r = 0; r < ramp; r++) { out[off - ramp + r] *= 1 - r / ramp; out[off + r] *= r / ramp; }
          off += en - st;
        }
        return { samples: out, savedSec: Math.max(0, (samples.length - out.length) / sr) };
      }
      function lookAheadLimiter(samples, sr, targetRms) {
        let sq = 0, cnt = 0;
        for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 0.014) { sq += samples[i] * samples[i]; cnt++; }
        const makeup = Math.min(5.2, Math.max(0.5, targetRms / (cnt > 100 ? Math.sqrt(sq / cnt) : 0.1)));
        const la = Math.max(32, Math.round(sr * 0.005)), ceil = 0.944, out = new Float32Array(samples.length), scaled = new Float32Array(samples.length);
        for (let i = 0; i < samples.length; i++) scaled[i] = samples[i] * makeup;
        const rel = Math.exp(-1 / (sr * 0.065)); let g = 1.0;
        for (let i = 0; i < scaled.length; i++) {
          let winPeak = 0; const end = Math.min(scaled.length, i + la);
          for (let j = i; j < end; j += 2) { const a = Math.abs(scaled[j]); if (a > winPeak) winPeak = a; }
          const req = winPeak > ceil ? (ceil / winPeak) : 1.0;
          if (req < g) g += (req - g) * (2.5 / la); else g = g * rel + req * (1 - rel);
          out[i] = Math.max(-ceil, Math.min(ceil, scaled[i] * g));
        }
        return out;
      }
      function mixAutoDuckedBGM(voice, bgm, sr, bgmVol) {
        const out = new Float32Array(voice.length), atk = 1 / (sr * 0.025), rel = 1 / (sr * 0.42);
        const fadeOut = Math.min(Math.floor(sr * 0.8), Math.floor(voice.length * 0.25)); let env = 0, dk = 1.0;
        for (let i = 0; i < voice.length; i++) {
          const av = Math.abs(voice[i]);
          env = av > env ? env * 0.9 + av * 0.1 : env * 0.998 + av * 0.002;
          const tg = env > 0.028 ? 0.28 : 1.0;
          dk += tg < dk ? Math.max(tg - dk, -atk) : Math.min(tg - dk, rel);
          const tail = i > voice.length - fadeOut ? (voice.length - i) / fadeOut : 1.0;
          out[i] = Math.max(-0.95, Math.min(0.95, voice[i] + bgm[i % bgm.length] * bgmVol * dk * tail));
        }
        return out;
      }
      function cleanDCAndFades(samples, sr) {
        let mean = 0, cnt = 0; const step = Math.max(1, Math.floor(samples.length / 20000));
        for (let i = 0; i < samples.length; i += step) { mean += samples[i]; cnt++; }
        mean /= Math.max(1, cnt);
        const fade = Math.min(Math.floor(sr * 0.015), Math.floor(samples.length * 0.1));
        for (let i = 0; i < samples.length; i++) {
          let v = samples[i] - mean;
          if (i < fade) v *= i / fade; else if (i > samples.length - fade) v *= (samples.length - i) / fade;
          samples[i] = v;
        }
        return samples;
      }
      function resampleLinear(samples, inSr, outSr) {
        if (inSr === outSr) return samples;
        const ratio = inSr / outSr, nLen = Math.floor(samples.length / ratio), out = new Float32Array(nLen);
        for (let i = 0; i < nLen; i++) {
          const p = i * ratio, ix = Math.floor(p), f = p - ix, s0 = samples[ix] || 0, s1 = samples[ix + 1] || s0;
          out[i] = s0 + (s1 - s0) * f;
        }
        return out;
      }
      function encodeWAVBuffer(samples, sr) {
        const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
        const ws = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
        ws(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); ws(8, "WAVE"); ws(12, "fmt ");
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        ws(36, "data"); v.setUint32(40, samples.length * 2, true);
        for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
          const x = Math.max(-1, Math.min(1, samples[i]));
          v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7FFF, true);
        }
        return buf;
      }
      function runPipeline(payload, progressCb) {
        const sr = payload.sr, opts = payload.opts;
        let ch = new Float32Array(payload.voice);
        progressCb(36, "2/5 • FFT Spectral Subtraction (Noise Profile)...");
        ch = spectralSubtract(ch, sr, opts.noise);
        ch = adaptiveGate(ch, sr, opts.noise * 0.75);
        if (opts.sub > 0.01) { progressCb(54, "3/5 • Synthesizing Sub-Harmonic Bass Layer..."); ch = applySubHarmonic(ch, sr, opts.sub); }
        let savedSec = 0;
        if (opts.trim) { progressCb(66, "3/5 • Trimming Dead Silences (Click-Free)..."); const t = trimLongSilences(ch, sr); ch = t.samples; savedSec = t.savedSec; }
        progressCb(78, "4/5 • 5ms Look-Ahead Peak Limiter & LUFS Master...");
        ch = lookAheadLimiter(ch, sr, opts.targetRms);
        if (payload.bgm && payload.bgm.byteLength > 0) { progressCb(89, "4/5 • Mixing Auto-Ducked BGM (-11 dB)..."); ch = mixAutoDuckedBGM(ch, new Float32Array(payload.bgm), sr, opts.bgmVol); }
        ch = cleanDCAndFades(ch, sr);
        progressCb(96, "5/5 • Encoding Master WAV...");
        const outSr = opts.exportSr || sr;
        const wavBuf = encodeWAVBuffer(resampleLinear(ch, sr, outSr), outSr);
        return { wavBuf, mastered44k: ch.buffer, durationSec: ch.length / sr, savedSec, outSr };
      }
      self.onmessage = function (e) {
        try {
          const res = runPipeline(e.data, (pct, msg) => self.postMessage({ type: "progress", pct, msg }));
          self.postMessage({ type: "done", wavBuf: res.wavBuf, mastered44k: res.mastered44k, durationSec: res.durationSec, savedSec: res.savedSec, outSr: res.outSr }, [res.wavBuf, res.mastered44k]);
        } catch (err) { self.postMessage({ type: "error", message: err && err.message ? err.message : "Worker DSP failed" }); }
      };
    `;
  }

  function runOfflineMaster(voiceFloat32, bgmFloat32, sr, opts, onProgress) {
    return new Promise((resolve, reject) => {
      const workerSrc = buildWorkerSource();
      let worker = null, url = null;
      try { url = URL.createObjectURL(new Blob([workerSrc], { type: "application/javascript" })); worker = new Worker(url); } catch { worker = null; }
      if (worker) {
        worker.onmessage = e => {
          const d = e.data;
          if (d.type === "progress") onProgress(d.pct, d.msg);
          else if (d.type === "done") { worker.terminate(); if (url) URL.revokeObjectURL(url); resolve({ wavBlob: new Blob([d.wavBuf], { type: "audio/wav" }), mastered44k: new Float32Array(d.mastered44k), durationSec: d.durationSec, savedSec: d.savedSec, outSr: d.outSr }); }
          else if (d.type === "error") { worker.terminate(); if (url) URL.revokeObjectURL(url); reject(new Error(d.message)); }
        };
        worker.onerror = () => { worker.terminate(); if (url) URL.revokeObjectURL(url); runFallbackMainThread(voiceFloat32, bgmFloat32, sr, opts, onProgress).then(resolve).catch(reject); };
        const vCopy = new Float32Array(voiceFloat32), transfers = [vCopy.buffer];
        let bBuf = null;
        if (bgmFloat32) { const bCopy = new Float32Array(bgmFloat32); bBuf = bCopy.buffer; transfers.push(bBuf); }
        worker.postMessage({ voice: vCopy.buffer, bgm: bBuf, sr, opts }, transfers);
      } else {
        runFallbackMainThread(voiceFloat32, bgmFloat32, sr, opts, onProgress).then(resolve).catch(reject);
      }
    });
  }

  async function runFallbackMainThread(voiceFloat32, bgmFloat32, sr, opts, onProgress) {
    const src = buildWorkerSource().replace("self.onmessage", "const _unused");
    const fn = new Function("payload", "progressCb", src + "\nreturn runPipeline(payload, progressCb);");
    const res = fn({ voice: new Float32Array(voiceFloat32).buffer, bgm: bgmFloat32 ? new Float32Array(bgmFloat32).buffer : null, sr, opts }, onProgress);
    return { wavBlob: new Blob([res.wavBuf], { type: "audio/wav" }), mastered44k: new Float32Array(res.mastered44k), durationSec: res.durationSec, savedSec: res.savedSec, outSr: res.outSr };
  }

  root.VoxoraDSP = { WORKLET_CODE, runOfflineMaster };
})(window);
      
