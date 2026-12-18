(() => {
  "use strict";
  const $ = id => document.getElementById(id);

  // Exact 5-Minute Busy-Aware Banner Ad Engine (set to 10 for quick test)
  const AD_WAIT_SECONDS = 300;
  const MAX_FILE_MB = 60;

  const AdGuard = {
    elapsed: false, shown: false,
    busy: { picker: false, decode: false, record: false, exportWav: false, exportVid: false },
    init() {
      setTimeout(() => { this.elapsed = true; this.tryShow(); }, AD_WAIT_SECONDS * 1000);
      $("btnCloseAd").addEventListener("click", () => { $("adBar").classList.remove("visible"); document.body.classList.remove("has-ad"); });
    },
    set(k, v) { this.busy[k] = v; if (!v) this.tryShow(); },
    isBusy() { return Object.values(this.busy).some(Boolean); },
    tryShow() {
      if (this.shown || !this.elapsed || this.isBusy()) return;
      this.shown = true; $("adBar").classList.add("visible"); document.body.classList.add("has-ad");
    }
  };
  AdGuard.init();

  const MODES = {
    sm7b:      { bass: 70, sub: 24, clarity: 75, deEss: 65, noise: 65, warmth: 36, room: 10, pace: 1.00, hp: 78, bf: 115, mf: 340, mc: -4.2, pf: 3100, pg: 3.0, air: -0.8 },
    condenser: { bass: 54, sub: 14, clarity: 86, deEss: 72, noise: 60, warmth: 24, room: 8,  pace: 1.00, hp: 85, bf: 128, mf: 380, mc: -3.5, pf: 3500, pg: 3.4, air: 2.2  },
    phone:     { bass: 78, sub: 28, clarity: 90, deEss: 78, noise: 84, warmth: 40, room: 5,  pace: 1.00, hp: 96, bf: 112, mf: 430, mc: -6.0, pf: 2900, pg: 3.6, air: 1.0  },
    narrator:  { bass: 84, sub: 56, clarity: 78, deEss: 68, noise: 70, warmth: 46, room: 15, pace: 0.95, hp: 68, bf: 108, mf: 350, mc: -4.6, pf: 2800, pg: 2.6, air: -1.5 },
    radio:     { bass: 68, sub: 26, clarity: 88, deEss: 74, noise: 80, warmth: 34, room: 6,  pace: 1.01, hp: 90, bf: 124, mf: 390, mc: -4.8, pf: 3300, pg: 3.8, air: 1.4  }
  };
  const TARGET_RMS = { yt: 0.21, reels: 0.26, pod: 0.17 };
  const Store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }
  };

  let curMode = "sm7b", curPlat = "yt", isBypass = false;
  let voiceBuf = null, bgmBuf = null, wavePeaks = null, lastDiag = null;
  let fileBase = "Voxora", wavUrl = null, vidUrl = null;
  let liveCtx = null, workletLoaded = false, workletSupported = false;
  let liveSrc = null, liveNodes = null, liveAnalyser = null;
  let isPlaying = false, startAt = 0, playOffset = 0, rafId = null;
  let mediaRec = null, recChunks = [], recTimer = null, recSec = 0, recCtx = null, recRaf = null;

  const rBass = $("rBass"), rSub = $("rSub"), rClarity = $("rClarity"), rDeEss = $("rDeEss"), rNoise = $("rNoise"), rWarmth = $("rWarmth"), rRoom = $("rRoom"), rPace = $("rPace"), rBgmVol = $("rBgmVol");
  const fmt = s => (!isFinite(s) || s < 0 ? "0:00" : `${Math.floor(s / 60)}:${Math.floor(s % 60) < 10 ? "0" : ""}${Math.floor(s % 60)}`);

  function getOpts() {
    return { mode: curMode, plat: curPlat, targetRms: TARGET_RMS[curPlat] || 0.21, bass: rBass.value / 100, sub: rSub.value / 100, clarity: rClarity.value / 100, deEss: rDeEss.value / 100, noise: rNoise.value / 100, warmth: rWarmth.value / 100, room: rRoom.value / 100, pace: parseFloat(rPace.value), hook: $("chkHook").checked, trim: $("chkTrim").checked, bgmVol: rBgmVol.value / 100, exportSr: parseInt($("selSr").value, 10) };
  }

  function syncLabels() {
    $("vBass").textContent = rBass.value + "%"; $("vSub").textContent = rSub.value + "\%"; $("vClarity").textContent = rClarity.value + "%";
    $("vDeEss").textContent = rDeEss.value + "%"; $("vNoise").textContent = rNoise.value + "\%"; $("vWarmth").textContent = rWarmth.value + "%";
    $("vRoom").textContent = rRoom.value + "%"; $("vPace").textContent = Number(rPace.value).toFixed(2) + "x"; $("vBgmVol").textContent = rBgmVol.value + "%";
    $("hookCard").classList.toggle("on", $("chkHook").checked);
    updateLiveDSP();
  }
  [rBass, rSub, rClarity, rDeEss, rNoise, rWarmth, rRoom, rPace, rBgmVol].forEach(el => el.addEventListener("input", syncLabels));
  $("chkHook").addEventListener("change", syncLabels);

  function selectMode(k, applyDefaults = true) {
    curMode = k;
    document.querySelectorAll(".mode-btn").forEach(b => b.classList.toggle("active", b.dataset.mode === k));
    if (applyDefaults && MODES[k]) {
      const m = MODES[k];
      rBass.value = m.bass; rSub.value = m.sub; rClarity.value = m.clarity; rDeEss.value = m.deEss;
      rNoise.value = m.noise; rWarmth.value = m.warmth; rRoom.value = m.room; rPace.value = m.pace;
    }
    syncLabels();
  }
  document.querySelectorAll(".mode-btn").forEach(b => b.addEventListener("click", () => selectMode(b.dataset.mode, true)));

  function selectPlat(k) { curPlat = k; document.querySelectorAll(".plat-btn").forEach(b => b.classList.toggle("active", b.dataset.plat === k)); updateLiveDSP(); }
  document.querySelectorAll(".plat-btn").forEach(b => b.addEventListener("click", () => selectPlat(b.dataset.plat)));

  function applyPatch(p) {
    if (p.mode) selectMode(p.mode, false); if (p.plat) selectPlat(p.plat);
    if (p.bass !== undefined) rBass.value = p.bass; if (p.sub !== undefined) rSub.value = p.sub;
    if (p.clarity !== undefined) rClarity.value = p.clarity; if (p.deEss !== undefined) rDeEss.value = p.deEss;
    if (p.noise !== undefined) rNoise.value = p.noise; if (p.warmth !== undefined) rWarmth.value = p.warmth;
    if (p.room !== undefined) rRoom.value = p.room; if (p.pace !== undefined) rPace.value = p.pace;
    if (p.hook !== undefined) $("chkHook").checked = !!p.hook; if (p.trim !== undefined) $("chkTrim").checked = !!p.trim;
    syncLabels(); $("statusLine").textContent = "Signal chain tuned. Press PLAY to audition live A/B.";
  }

  $("btnReset").addEventListener("click", () => { selectMode("sm7b", true); selectPlat("yt"); $("chkHook").checked = false; $("chkTrim").checked = false; syncLabels(); $("statusLine").textContent = "DSP chain reset to Podcast SM7B defaults."; });
                                                                            async function ensureLiveContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!liveCtx || liveCtx.state === "closed") { liveCtx = new AC(); workletLoaded = false; }
    if (liveCtx.state === "suspended") await liveCtx.resume();
    if (!workletLoaded) {
      workletLoaded = true;
      if (liveCtx.audioWorklet && window.VoxoraDSP && window.VoxoraDSP.WORKLET_CODE) {
        try { const blob = new Blob([window.VoxoraDSP.WORKLET_CODE], { type: "application/javascript" }); const url = URL.createObjectURL(blob); await liveCtx.audioWorklet.addModule(url); URL.revokeObjectURL(url); workletSupported = true; }
        catch { workletSupported = false; }
      }
      $("engineBadge").textContent = workletSupported ? "AUDIOWORKLET + WORKER FFT • ZERO UPLOAD" : "NATIVE WEB AUDIO + WORKER FFT • ZERO UPLOAD";
    }
  }
  $("engineBadge").textContent = (window.AudioWorkletNode && window.Worker) ? "AUDIOWORKLET + WORKER FFT READY" : "CLIENT-SIDE WEB AUDIO DSP READY";

  function tubeCurve(amt) { const n = 1024, c = new Float32Array(n), drive = 1 + amt * 3.2, norm = Math.tanh(drive); for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; c[i] = amt <= 0.01 ? x : Math.tanh(x * drive) / norm; } return c; }
  function makeBoothIR(ctx) { const sr = ctx.sampleRate, len = Math.floor(sr * 0.058), ir = ctx.createBuffer(1, len, sr), ch = ir.getChannelData(0), pre = Math.floor(sr * 0.006); let lp = 0; for (let i = pre; i < len; i++) { lp = lp * 0.74 + (Math.random() * 2 - 1) * 0.26; ch[i] = lp * Math.pow(1 - (i - pre) / (len - pre), 3.6); } return ir; }

  function buildCoreEQAndDynamics(ctx, srcNode, destNode, o, isLive, playOffsetSec = 0) {
    const m = MODES[o.mode] || MODES.sm7b;
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = m.hp;
    const bass = ctx.createBiquadFilter(); bass.type = "peaking"; bass.frequency.value = m.bf; bass.Q.value = 0.85;
    const mud = ctx.createBiquadFilter(); mud.type = "peaking"; mud.frequency.value = m.mf; mud.Q.value = 1.35; mud.gain.value = m.mc * o.clarity;
    const pres = ctx.createBiquadFilter(); pres.type = "peaking"; pres.frequency.value = m.pf; pres.Q.value = 1.1;
    const deEss = ctx.createBiquadFilter(); deEss.type = "peaking"; deEss.frequency.value = 6300; deEss.Q.value = 2.2; deEss.gain.value = -4.6 * o.deEss;
    const air = ctx.createBiquadFilter(); air.type = "highshelf"; air.frequency.value = 10200; air.gain.value = m.air;
    const baseBass = 6.2 * o.bass, basePres = m.pg * o.clarity;
    bass.gain.value = baseBass; pres.gain.value = basePres;
    if (o.hook) {
      const now = isLive ? ctx.currentTime : 0, rem = 3.0 - playOffsetSec;
      if (rem > 0.15) {
        bass.gain.setValueAtTime(baseBass + 3.4, now); bass.gain.setValueAtTime(baseBass + 3.4, now + Math.max(0.05, rem - 0.35)); bass.gain.linearRampToValueAtTime(baseBass, now + rem + 0.35);
        pres.gain.setValueAtTime(basePres + 2.4, now); pres.gain.setValueAtTime(basePres + 2.4, now + Math.max(0.05, rem - 0.35)); pres.gain.linearRampToValueAtTime(basePres, now + rem + 0.35);
      }
    }
    srcNode.connect(hp); hp.connect(bass); bass.connect(mud); mud.connect(pres); pres.connect(deEss); deEss.connect(air);
    const postBooth = ctx.createGain(), conv = ctx.createConvolver(); conv.buffer = makeBoothIR(ctx);
    const roomLP = ctx.createBiquadFilter(); roomLP.type = "lowpass"; roomLP.frequency.value = 2600;
    const wetR = ctx.createGain(); wetR.gain.value = o.room;
    air.connect(postBooth); air.connect(conv); conv.connect(roomLP); roomLP.connect(wetR); wetR.connect(postBooth);
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -19; comp.knee.value = 16; comp.ratio.value = 3.4; comp.attack.value = 0.007; comp.release.value = 0.13;
    const makeup = ctx.createGain(); makeup.gain.value = o.plat === "reels" ? 1.55 : o.plat === "pod" ? 1.18 : 1.35;
    postBooth.connect(comp); comp.connect(makeup);
    let workletNode = null, shaper = null, dryW = null, wetW = null;
    if (isLive && workletSupported) {
      workletNode = new AudioWorkletNode(ctx, "voxora-live-processor", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      workletNode.parameters.get("subAmount").value = o.sub; workletNode.parameters.get("warmth").value = o.warmth; workletNode.parameters.get("bypass").value = 0;
      makeup.connect(workletNode); workletNode.connect(destNode);
    } else {
      dryW = ctx.createGain(); dryW.gain.value = 1 - o.warmth * 0.35;
      shaper = ctx.createWaveShaper(); shaper.curve = tubeCurve(o.warmth); shaper.oversample = "2x";
      wetW = ctx.createGain(); wetW.gain.value = o.warmth * 0.38;
      makeup.connect(dryW); dryW.connect(destNode); makeup.connect(shaper); shaper.connect(wetW); wetW.connect(destNode);
    }
    return { hp, bass, mud, pres, deEss, air, wetR, comp, makeup, workletNode, shaper, dryW, wetW };
  }

  function updateLiveDSP() {
    if (!liveNodes || !liveCtx) return;
    const o = getOpts(), m = MODES[o.mode] || MODES.sm7b, t = liveCtx.currentTime;
    liveNodes.hp.frequency.setTargetAtTime(m.hp, t, 0.02); liveNodes.bass.frequency.setTargetAtTime(m.bf, t, 0.02);
    liveNodes.bass.gain.cancelScheduledValues(t); liveNodes.bass.gain.setTargetAtTime(6.2 * o.bass, t, 0.02);
    liveNodes.mud.frequency.setTargetAtTime(m.mf, t, 0.02); liveNodes.mud.gain.setTargetAtTime(m.mc * o.clarity, t, 0.02);
    liveNodes.pres.frequency.setTargetAtTime(m.pf, t, 0.02); liveNodes.pres.gain.cancelScheduledValues(t); liveNodes.pres.gain.setTargetAtTime(m.pg * o.clarity, t, 0.02);
    liveNodes.deEss.gain.setTargetAtTime(-4.6 * o.deEss, t, 0.02); liveNodes.air.gain.setTargetAtTime(m.air, t, 0.02); liveNodes.wetR.gain.setTargetAtTime(o.room, t, 0.02);
    liveNodes.makeup.gain.setTargetAtTime(o.plat === "reels" ? 1.55 : o.plat === "pod" ? 1.18 : 1.35, t, 0.02);
    if (liveNodes.workletNode) { liveNodes.workletNode.parameters.get("subAmount").setTargetAtTime(o.sub, t, 0.02); liveNodes.workletNode.parameters.get("warmth").setTargetAtTime(o.warmth, t, 0.02); }
    else if (liveNodes.shaper) { liveNodes.dryW.gain.setTargetAtTime(1 - o.warmth * 0.35, t, 0.02); liveNodes.wetW.gain.setTargetAtTime(o.warmth * 0.38, t, 0.02); liveNodes.shaper.curve = tubeCurve(o.warmth); }
    if (liveSrc) liveSrc.playbackRate.setTargetAtTime(isBypass ? 1.0 : o.pace, t, 0.02);
  }

  function setBypass(bypass) {
    isBypass = bypass; $("btnStudio").classList.toggle("active", !bypass); $("btnBypass").classList.toggle("active", bypass);
    if (liveNodes && liveCtx) { const t = liveCtx.currentTime; liveNodes.wetGate.gain.setTargetAtTime(bypass ? 0 : 1, t, 0.015); liveNodes.dryGate.gain.setTargetAtTime(bypass ? 1 : 0, t, 0.015); if (liveSrc) liveSrc.playbackRate.setTargetAtTime(bypass ? 1.0 : parseFloat(rPace.value), t, 0.02); }
  }
  $("btnStudio").addEventListener("click", () => setBypass(false));
  $("btnBypass").addEventListener("click", () => setBypass(true));
      function getMono(buf) { if (buf.numberOfChannels === 1) return buf.getChannelData(0); const L = buf.getChannelData(0), R = buf.getChannelData(1), out = new Float32Array(buf.length); for (let i = 0; i < buf.length; i++) out[i] = (L[i] + R[i]) * 0.5; return out; }

  function diagnoseAudio(buf) {
    const ch = getMono(buf), sr = buf.sampleRate, win = Math.floor(sr * 0.025), rmsArr = []; let silFrames = 0, peak = 0;
    for (let i = 0; i < ch.length; i += win) {
      let s = 0, n = Math.min(win, ch.length - i);
      for (let j = 0; j < n; j++) { const v = ch[i + j]; s += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
      const r = Math.sqrt(s / n); rmsArr.push(r); if (r < 0.015) silFrames++;
    }
    const sorted = [...rmsArr].sort((a, b) => a - b), nf = sorted[Math.floor(sorted.length * 0.12)] || 0.0001;
    const active = sorted.filter(v => v > 0.015), sp = active.length ? active[Math.floor(active.length * 0.65)] : 0.01, silSec = (silFrames * win) / sr;
    const toDb = v => (20 * Math.log10(Math.max(1e-5, v))).toFixed(1), notes = [];
    const rec = { mode: "sm7b", plat: "yt", bass: 70, sub: 25, clarity: 78, deEss: 68, noise: 60, warmth: 35, room: 10, pace: 1.00, trim: false };
    if (nf > 0.014) { notes.push("High ambient noise floor — FFT spectral cut recommended"); rec.mode = "phone"; rec.noise = 88; rec.room = 5; }
    else if (nf > 0.007) { notes.push("Mild room hiss detected"); rec.noise = 72; }
    if (sp < 0.085) { notes.push("Low speech RMS — loudness mastering needed"); rec.bass = 78; }
    if (peak > 0.96) notes.push("Peak clipping risk — 5ms Look-Ahead Limiter active");
    if (silSec > 2.0) { notes.push(`${silSec.toFixed(1)}s dead silence can be trimmed`); rec.trim = true; }
    if (!notes.length) notes.push("Clean recording — ready for broadcast studio polish");
    return { nfDb: toDb(nf), rmsDb: toDb(sp), peakDb: toDb(peak), silSec, notes, rec };
  }

  function computePeaks(buf, bars = 260) { const ch = getMono(buf), step = Math.max(1, Math.floor(ch.length / bars)), peaks = new Float32Array(bars); for (let i = 0; i < bars; i++) { let mx = 0, st = i * step; for (let j = 0; j < step && st + j < ch.length; j += 8) { const a = Math.abs(ch[st + j]); if (a > mx) mx = a; } peaks[i] = mx; } return peaks; }

  function drawViz(progress = 0) {
    const cv = $("vizCanvas"), c = cv.getContext("2d"), w = cv.width, h = cv.height;
    c.fillStyle = "#0d0f14"; c.fillRect(0, 0, w, h); c.strokeStyle = "#1b202b"; c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
    if (voiceBuf && $("chkHook").checked) { c.fillStyle = "rgba(229, 169, 60, 0.09)"; c.fillRect(0, 0, Math.min(w, (3.0 / voiceBuf.duration) * w), h); }
    if (liveAnalyser && isPlaying) {
      const freq = new Uint8Array(liveAnalyser.frequencyBinCount); liveAnalyser.getByteFrequencyData(freq);
      const bands = 64, bw = w / bands;
      for (let i = 0; i < bands; i++) { const bh = (freq[i] / 255) * (h * 0.85); c.fillStyle = isBypass ? "rgba(229,169,60,0.22)" : "rgba(34,197,94,0.25)"; c.fillRect(i * bw, h - bh, bw - 1.5, bh); }
      const td = new Uint8Array(liveAnalyser.fftSize); liveAnalyser.getByteTimeDomainData(td);
      let pk = 0; for (let i = 0; i < td.length; i++) pk = Math.max(pk, Math.abs(td[i] - 128) / 128);
      $("vuFill").style.width = Math.min(100, Math.round(pk * 135)) + "%";
      const gr = (!isBypass && liveNodes) ? Math.min(100, Math.abs(liveNodes.comp.reduction) * 7) : 0;
      $("grFill").style.width = gr.toFixed(0) + "%";
    } else { $("vuFill").style.width = "0%"; $("grFill").style.width = "0%"; }
    if (wavePeaks) {
      const bw = w / wavePeaks.length, px = progress * w;
      for (let i = 0; i < wavePeaks.length; i++) { const x = i * bw, bh = Math.max(2, wavePeaks[i] * (h - 14)); c.fillStyle = x <= px ? (isBypass ? "#e5a93c" : "#22c55e") : "#364050"; c.fillRect(x, (h - bh) / 2, Math.max(1, bw - 0.8), bh); }
      c.fillStyle = "#ffffff"; c.fillRect(px, 0, 1.5, h);
    }
  }

  function stopLive(resetPos = false) {
    if (liveSrc) { try { liveSrc.onended = null; liveSrc.stop(); } catch {} liveSrc = null; }
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    isPlaying = false; $("btnPlay").textContent = "PLAY";
    if (resetPos) { playOffset = 0; $("seekBar").value = 0; $("timeDisp").textContent = `0:00 / ${voiceBuf ? fmt(voiceBuf.duration) : "0:00"}`; }
    drawViz(voiceBuf ? playOffset / voiceBuf.duration : 0);
  }

  async function startLive(fromSec = playOffset) {
    if (!voiceBuf) return; stopLive(false); await ensureLiveContext();
    const o = getOpts(); playOffset = Math.max(0, Math.min(voiceBuf.duration - 0.05, fromSec));
    liveSrc = liveCtx.createBufferSource(); liveSrc.buffer = voiceBuf; liveSrc.playbackRate.value = isBypass ? 1.0 : o.pace;
    const wetGate = liveCtx.createGain(), dryGate = liveCtx.createGain(), master = liveCtx.createGain();
    wetGate.gain.value = isBypass ? 0 : 1; dryGate.gain.value = isBypass ? 1 : 0;
    liveAnalyser = liveCtx.createAnalyser(); liveAnalyser.fftSize = 256;
    const dsp = buildCoreEQAndDynamics(liveCtx, liveSrc, wetGate, o, true, playOffset);
    liveSrc.connect(dryGate); wetGate.connect(master); dryGate.connect(master); master.connect(liveAnalyser); liveAnalyser.connect(liveCtx.destination);
    liveNodes = { ...dsp, wetGate, dryGate };
    startAt = liveCtx.currentTime; liveSrc.start(0, playOffset); isPlaying = true; $("btnPlay").textContent = "PAUSE";
    liveSrc.onended = () => { if (isPlaying) stopLive(true); };
    const loop = () => {
      if (!isPlaying || !voiceBuf) return;
      const rate = isBypass ? 1.0 : parseFloat(rPace.value), cur = Math.min(voiceBuf.duration, playOffset + (liveCtx.currentTime - startAt) * rate);
      $("seekBar").value = Math.floor((cur / voiceBuf.duration) * 1000); $("timeDisp").textContent = `${fmt(cur)} / ${fmt(voiceBuf.duration)}`; drawViz(cur / voiceBuf.duration);
      rafId = requestAnimationFrame(loop);
    };
    loop();
  }

  $("btnPlay").addEventListener("click", () => { if (!voiceBuf) return; if (isPlaying) { const rate = isBypass ? 1.0 : parseFloat(rPace.value); playOffset = Math.min(voiceBuf.duration, playOffset + (liveCtx.currentTime - startAt) * rate); stopLive(false); } else startLive(playOffset); });
  function seekToFrac(frac) { if (!voiceBuf) return; const t = Math.max(0, Math.min(1, frac)) * voiceBuf.duration; playOffset = t; $("timeDisp").textContent = `${fmt(t)} / ${fmt(voiceBuf.duration)}`; if (isPlaying) startLive(t); else drawViz(frac); }
  $("seekBar").addEventListener("input", () => seekToFrac($("seekBar").value / 1000));
  $("vizCanvas").addEventListener("click", e => { const r = $("vizCanvas").getBoundingClientRect(); seekToFrac((e.clientX - r.left) / r.width); });

  function mountBuffer(buf, label) {
    stopLive(true); voiceBuf = buf; fileBase = label.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_") || "Voxora";
    wavePeaks = computePeaks(buf); lastDiag = diagnoseAudio(buf);
    $("durTag").textContent = `${buf.duration.toFixed(1)}s • ${Math.round(buf.sampleRate / 1000)}kHz`;
    $("fileMeta").classList.remove("hidden"); $("fileMeta").textContent = `SOURCE: ${label} (${buf.numberOfChannels}ch, ${buf.duration.toFixed(1)}s)`;
    $("mNoise").textContent = lastDiag.nfDb + " dB"; $("mRms").textContent = lastDiag.rmsDb + " dB"; $("mPeak").textContent = lastDiag.peakDb + " dB"; $("mSil").textContent = lastDiag.silSec.toFixed(1) + " s";
    $("diagNotes").innerHTML = lastDiag.notes.map(n => `<span class="diag-tag">${n}</span>`).join(""); $("diagPanel").classList.remove("hidden");
    $("btnPlay").disabled = false; $("seekBar").disabled = false; $("btnExportWav").disabled = false; $("btnExportVid").disabled = false;
    $("dlRow").classList.add("hidden"); $("timeDisp").textContent = `0:00 / ${fmt(buf.duration)}`; $("statusLine").textContent = "Loaded. Press PLAY for live Studio vs Bypass monitoring, or render master.";
    drawViz(0);
    }
        async function decodeBlob(blob) { const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC(); try { return await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { try { await ctx.close(); } catch {} } }
  ["lblUpload", "lblBgm"].forEach(id => { $(id).addEventListener("click", () => { AdGuard.set("picker", true); const back = () => { window.removeEventListener("focus", back); setTimeout(() => AdGuard.set("picker", false), 500); }; window.addEventListener("focus", back); }); });

  $("fileInput").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > MAX_FILE_MB * 1024 * 1024) { $("statusLine").textContent = `File exceeds ${MAX_FILE_MB}MB mobile RAM safety limit.`; return; }
    AdGuard.set("decode", true); $("statusLine").textContent = "Decoding audio / extracting track from media...";
    try { mountBuffer(await decodeBlob(f), f.name); } catch { $("statusLine").textContent = "Decode failed. Select a valid MP3, WAV, M4A, OGG, or MP4 file."; }
    finally { AdGuard.set("picker", false); AdGuard.set("decode", false); }
  });

  $("bgmInput").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 30 * 1024 * 1024) { $("bgmName").textContent = "Max 30MB"; return; }
    AdGuard.set("decode", true); $("bgmName").textContent = "Loading...";
    try { bgmBuf = await decodeBlob(f); $("bgmName").textContent = f.name.slice(0, 16); $("btnClearBgm").classList.remove("hidden"); $("bgmVolRow").classList.remove("hidden"); }
    catch { bgmBuf = null; $("bgmName").textContent = "Error"; } finally { AdGuard.set("picker", false); AdGuard.set("decode", false); }
  });
  $("btnClearBgm").addEventListener("click", () => { bgmBuf = null; $("bgmInput").value = ""; $("bgmName").textContent = "Optional"; $("btnClearBgm").classList.add("hidden"); $("bgmVolRow").classList.add("hidden"); });

  $("btnRecord").addEventListener("click", async () => {
    if (mediaRec && mediaRec.state === "recording") { mediaRec.stop(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $("statusLine").textContent = "Live mic blocked in local WebView — open in Chrome or use Upload."; return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }); AdGuard.set("record", true); recChunks = [];
      mediaRec = new MediaRecorder(stream); mediaRec.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
      mediaRec.onstop = async () => {
        clearInterval(recTimer); if (recRaf) cancelAnimationFrame(recRaf); if (recCtx) { try { recCtx.close(); } catch {} recCtx = null; }
        $("recMeter").classList.add("hidden"); stream.getTracks().forEach(t => t.stop()); $("btnRecord").classList.remove("recording");
        $("recLabel").textContent = "RECORD LIVE MIC"; $("recSub").textContent = "Direct browser capture";
        try { mountBuffer(await decodeBlob(new Blob(recChunks, { type: mediaRec.mimeType || "audio/webm" })), "Mic_Recording.webm"); } catch { $("statusLine").textContent = "Could not decode recorded audio."; }
        AdGuard.set("record", false);
      };
      const AC = window.AudioContext || window.webkitAudioContext; recCtx = new AC(); const an = recCtx.createAnalyser(); an.fftSize = 256;
      recCtx.createMediaStreamSource(stream).connect(an); const arr = new Uint8Array(an.frequencyBinCount); $("recMeter").classList.remove("hidden");
      const mLoop = () => { an.getByteTimeDomainData(arr); let pk = 0; for (let i = 0; i < arr.length; i++) pk = Math.max(pk, Math.abs(arr[i] - 128)); $("recMeterFill").style.width = Math.min(100, pk * 1.45) + "%"; recRaf = requestAnimationFrame(mLoop); };
      mLoop(); mediaRec.start(); recSec = 0; $("btnRecord").classList.add("recording"); $("recLabel").textContent = "STOP (0s)"; $("recSub").textContent = "Tap to finish capture";
      recTimer = setInterval(() => { recSec++; $("recLabel").textContent = `STOP (${recSec}s)`; }, 1000);
    } catch { AdGuard.set("record", false); $("statusLine").textContent = "Mic permission denied."; }
  });

  $("btnAutoTune").addEventListener("click", () => { if (lastDiag) applyPatch(lastDiag.rec); });
  const syncDna = () => $("btnLoadDna").classList.toggle("hidden", !Store.get("voxora_dna_v4"));
  $("btnSaveDna").addEventListener("click", () => { Store.set("voxora_dna_v4", JSON.stringify({ mode: curMode, plat: curPlat, bass: rBass.value, sub: rSub.value, clarity: rClarity.value, deEss: rDeEss.value, noise: rNoise.value, warmth: rWarmth.value, room: rRoom.value, pace: rPace.value, hook: $("chkHook").checked, trim: $("chkTrim").checked })); syncDna(); $("statusLine").textContent = "Custom Mic DNA preset saved locally."; });
  $("btnLoadDna").addEventListener("click", () => { const r = Store.get("voxora_dna_v4"); if (r) applyPatch(JSON.parse(r)); });
  syncDna();

  async function renderMasterAudio() {
    const o = getOpts(), SR = 44100, OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    $("progWrap").classList.remove("hidden"); $("progFill").style.width = "16%"; $("statusLine").textContent = "1/5 • OfflineAudioContext EQ, Viral Hook & Studio Booth...";
    const outLen = Math.ceil((voiceBuf.duration / o.pace) * SR) + Math.ceil(0.2 * SR), ctx = new OAC(1, outLen, SR), src = ctx.createBufferSource();
    src.buffer = voiceBuf; src.playbackRate.value = o.pace; buildCoreEQAndDynamics(ctx, src, ctx.destination, o, false, 0); src.start(0);
    const renderedVoice = (await ctx.startRendering()).getChannelData(0);
    let bgmMono = null;
    if (bgmBuf) { const bLen = Math.min(Math.ceil(bgmBuf.duration * SR), outLen), bCtx = new OAC(1, bLen, SR), bSrc = bCtx.createBufferSource(); bSrc.buffer = bgmBuf; bSrc.connect(bCtx.destination); bSrc.start(0); bgmMono = (await bCtx.startRendering()).getChannelData(0); }
    return window.VoxoraDSP.runOfflineMaster(renderedVoice, bgmMono, SR, o, (pct, msg) => { $("progFill").style.width = pct + "%"; $("statusLine").textContent = msg; });
  }

  $("btnExportWav").addEventListener("click", async () => {
    if (!voiceBuf) return; stopLive(false); AdGuard.set("exportWav", true); $("btnExportWav").disabled = true; $("btnExportVid").disabled = true;
    try {
      const res = await renderMasterAudio(); if (wavUrl) URL.revokeObjectURL(wavUrl); wavUrl = URL.createObjectURL(res.wavBlob);
      $("dlWavLink").href = wavUrl; $("dlWavLink").download = `${fileBase}_${curMode}_Voxora.wav`; $("dlRow").classList.remove("hidden"); $("progFill").style.width = "100%";
      const mb = (res.wavBlob.size / 1048576).toFixed(2), trimTxt = res.savedSec > 0.3 ? ` • Trimmed ${res.savedSec.toFixed(1)}s` : "";
      $("statusLine").textContent = `MASTER READY: ${res.durationSec.toFixed(1)}s • ${res.outSr === 44100 ? "44.1kHz" : "24kHz"} WAV (${mb} MB)${trimTxt}`;
    } catch (err) { $("statusLine").textContent = "Master render error: " + (err.message || "Try a shorter clip."); }
    finally { $("btnExportWav").disabled = false; $("btnExportVid").disabled = false; AdGuard.set("exportWav", false); }
  });

  $("btnExportVid").addEventListener("click", async () => {
    if (!voiceBuf) return;
    if (typeof MediaRecorder === "undefined") { $("statusLine").textContent = "Video export requires Chrome/modern browser."; return; }
    stopLive(false); AdGuard.set("exportVid", true); $("btnExportWav").disabled = true; $("btnExportVid").disabled = true;
    try {
      const res = await renderMasterAudio(), samples = res.mastered44k, SR = 44100;
      if (wavUrl) URL.revokeObjectURL(wavUrl); wavUrl = URL.createObjectURL(res.wavBlob);
      $("dlWavLink").href = wavUrl; $("dlWavLink").download = `${fileBase}_${curMode}_Voxora.wav`;
      const candidates = [{ mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" }, { mime: "video/mp4", ext: "mp4" }, { mime: "video/webm;codecs=vp8,opus", ext: "webm" }, { mime: "video/webm", ext: "webm" }];
      const picked = candidates.find(c => MediaRecorder.isTypeSupported(c.mime)) || { mime: "", ext: "webm" };
      const vCanvas = document.createElement("canvas"); vCanvas.width = 1280; vCanvas.height = 720; const vc = vCanvas.getContext("2d");
      const AC = window.AudioContext || window.webkitAudioContext, vCtx = new AC(), aBuf = vCtx.createBuffer(1, samples.length, SR);
      aBuf.getChannelData(0).set(samples); const src = vCtx.createBufferSource(); src.buffer = aBuf;
      const analyser = vCtx.createAnalyser(); analyser.fftSize = 256; const dest = vCtx.createMediaStreamDestination();
      src.connect(analyser); analyser.connect(dest);
      const stream = new MediaStream([...vCanvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
      const chunks = [], recorder = picked.mime ? new MediaRecorder(stream, { mimeType: picked.mime, videoBitsPerSecond: 1800000 }) : new MediaRecorder(stream);
      recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      const donePromise = new Promise(resolve => { recorder.onstop = () => resolve(new Blob(chunks, { type: picked.mime || "video/webm" })); });
      const freqData = new Uint8Array(analyser.frequencyBinCount), totalDur = samples.length / SR; let animId = null, startTime = 0;
      const drawFrame = () => {
        const elapsed = vCtx.currentTime - startTime, pct = Math.min(100, Math.round((elapsed / totalDur) * 100));
        $("progFill").style.width = pct + "%"; $("statusLine").textContent = `ENCODING VIDEO (${picked.ext.toUpperCase()}) • ${pct}% (${fmt(elapsed)} / ${fmt(totalDur)})`;
        vc.fillStyle = "#000000"; vc.fillRect(0, 0, 1280, 720); vc.strokeStyle = "#1a1f29"; vc.lineWidth = 2; vc.beginPath(); vc.moveTo(80, 360); vc.lineTo(1200, 360); vc.stroke();
        analyser.getByteFrequencyData(freqData);
        for (let i = 0; i < 64; i++) { const bh = Math.max(8, (freqData[i] / 255) * 260); vc.fillStyle = i % 2 === 0 ? "#e5a93c" : "#22c55e"; vc.fillRect(112 + i * 16.5, 360 - bh / 2, 12, bh); }
        vc.fillStyle = "#64748b"; vc.font = "bold 20px monospace"; vc.fillText(`VOXORA STUDIO MASTER  |  ${curMode.toUpperCase()}  |  ${fmt(elapsed)} / ${fmt(totalDur)}`, 112, 650);
        animId = requestAnimationFrame(drawFrame);
      };
      recorder.start(250); startTime = vCtx.currentTime; src.start(0); drawFrame();
      await new Promise(r => { src.onended = r; }); cancelAnimationFrame(animId); recorder.stop(); const vidBlob = await donePromise; try { await vCtx.close(); } catch {}
      if (vidUrl) URL.revokeObjectURL(vidUrl); vidUrl = URL.createObjectURL(vidBlob);
      $("dlVidLink").href = vidUrl; $("dlVidLink").download = `${fileBase}_${curMode}_Waveform.${picked.ext}`; $("dlVidLink").textContent = `DOWNLOAD WAVEFORM VIDEO (.${picked.ext.toUpperCase()})`;
      $("dlVidLink").classList.remove("hidden"); $("dlRow").classList.remove("hidden"); $("progFill").style.width = "100%";
      $("statusLine").textContent = `VIDEO READY: ${(vidBlob.size / 1048576).toFixed(2)} MB (.${picked.ext.toUpperCase()})`;
    } catch (err) { $("statusLine").textContent = "Video export failed: " + (err.message || "Browser unsupported."); }
    finally { $("btnExportWav").disabled = false; $("btnExportVid").disabled = false; AdGuard.set("exportVid", false); }
  });

  const GUIDE_RULES = [
    { k: ["fan", "noise", "echo", "hiss", "room", "phone", "shor", "gondhal"], txt: "PHONE & FAN RESCUE: Phone-to-Mic Fix + 88% FFT Spectral Noise Reduction + Auto-Trim.", p: { mode: "phone", plat: "yt", bass: 78, sub: 26, clarity: 90, deEss: 76, noise: 88, warmth: 38, room: 5, pace: 1.00, hook: false, trim: true } },
    { k: ["doc", "deep", "horror", "mystery", "narrator", "story", "cinematic", "heavy", "bass"], txt: "CINEMATIC DOCUMENTARY: Documentary Deep + 60% Sub-Harmonic Voice Deepener + 0.95x pace.", p: { mode: "narrator", plat: "yt", bass: 84, sub: 60, clarity: 78, deEss: 68, noise: 70, warmth: 46, room: 15, pace: 0.95, hook: false, trim: false } },
    { k: ["reel", "short", "hook", "viral", "punch", "insta", "tiktok", "fast"], txt: "VIRAL REELS & SHORTS: Viral Hook (0-3s) + Condenser + -12 LUFS + Auto-Trim.", p: { mode: "condenser", plat: "reels", bass: 64, sub: 22, clarity: 88, deEss: 72, noise: 68, warmth: 26, room: 7, pace: 1.02, hook: true, trim: true } },
    { k: ["game", "gaming", "stream", "radio", "commentary"], txt: "RADIO & GAMING PRO: Tight 82% FFT gate + 3.3kHz vocal presence.", p: { mode: "radio", plat: "yt", bass: 68, sub: 28, clarity: 88, deEss: 74, noise: 82, warmth: 34, room: 6, pace: 1.01, hook: false, trim: true } },
    { k: ["video", "capcut", "kinemaster", "inshot", "mp4", "waveform"], txt: "VIDEO-READY EXPORT: Tap EXPORT WAVEFORM VIDEO in Rack 05 to generate a 720p waveform clip.", p: null },
    { k: ["bgm", "music", "duck", "mix"], txt: "BGM AUTO-DUCKER: Load music in Rack 01 under BGM AUTO-DUCKER (18-24% level) and render.", p: null }
  ];

  function addGuideMsg(role, text, patch = null) {
    const div = document.createElement("div"); div.className = "g-msg " + role; div.textContent = text;
    if (patch) { const b = document.createElement("button"); b.type = "button"; b.className = "g-apply"; b.textContent = "APPLY TO SIGNAL CHAIN"; b.addEventListener("click", () => { applyPatch(patch); $("guideModal").classList.add("hidden"); }); div.appendChild(b); }
    $("guideList").appendChild(div); $("guideList").scrollTop = $("guideList").scrollHeight;
  }
  function runGuide(q) {
    const t = q.trim(); if (!t) return; addGuideMsg("user", t); const low = t.toLowerCase();
    if (/(scan|audit|check|diagnose|report|score)/.test(low)) {
      if (!lastDiag) addGuideMsg("bot", "No audio loaded yet. Upload a file or record live mic first.");
      else addGuideMsg("bot", `MEASURED SIGNAL — Noise Floor: ${lastDiag.nfDb} dB | RMS: ${lastDiag.rmsDb} dB | Peak: ${lastDiag.peakDb} dB | Silence: ${lastDiag.silSec.toFixed(1)}s.`, lastDiag.rec);
      return;
    }
    let best = null, hits = 0; for (const r of GUIDE_RULES) { const h = r.k.filter(w => low.includes(w)).length; if (h > hits) { hits = h; best = r; } }
    if (best) addGuideMsg("bot", best.txt, best.p); else addGuideMsg("bot", "Tell me your goal (e.g., 'Fix fan noise', 'Deep documentary voice', 'Viral Reels hook', 'Gaming mic', or 'Audit signal').");
  }

  addGuideMsg("bot", "VOXORA SIGNAL GUIDE ONLINE. Tap a quick preset or describe your audio issue.");
  $("btnGuide").addEventListener("click", () => { $("guideModal").classList.remove("hidden"); $("guideInput").focus(); });
  $("btnCloseGuide").addEventListener("click", () => $("guideModal").classList.add("hidden"));
  $("guideModal").addEventListener("click", e => { if (e.target === $("guideModal")) $("guideModal").classList.add("hidden"); });
  $("guideForm").addEventListener("submit", e => { e.preventDefault(); runGuide($("guideInput").value); $("guideInput").value = ""; });
  $("guideChips").querySelectorAll("button").forEach(b => b.addEventListener("click", () => runGuide(b.dataset.q)));

  syncLabels(); drawViz(0);
})();
        
