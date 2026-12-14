/* The browser extracts vocal events. Both ends calculate the same score from
   integers in cents and thousandths of a beat. No waveform is retained. */
(function () {
  'use strict';
  const version = 'sight-36';
  const clamp = x => Math.max(0, Math.min(1, x));
  const median = values => {
    if (!values.length) return 0;
    const s = [...values].sort((a, b) => a - b), i = s.length >> 1;
    return (s[i] + s[s.length - 1 - i]) / 2;
  };
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const inOctave = c => ((c + 600) % 1200 + 1200) % 1200 - 600;
  const fall = (x, full, zero) => clamp((zero - x) / (zero - full));
  const curve = [[35, 1], [50, .9], [75, .6], [100, .2], [120, 0]];

  function credit(c) {
    const e = Math.abs(c);
    if (e <= 35) return 1;
    for (let i = 1; i < curve.length; i++) {
      const [x, y] = curve[i], [a, b] = curve[i - 1];
      if (e <= x) return b + (y - b) * (e - a) / (x - a);
    }
    return 0;
  }

  function durationCredit(frac, beats = 1) {
    const lowFull = beats <= .35 ? .50 : .70;
    const lowZero = beats <= .35 ? .20 : .35;
    if (frac >= lowFull && frac <= 1.15) return 1;
    if (frac < lowFull) return clamp((frac - lowZero) / (lowFull - lowZero));
    return clamp((1.60 - frac) / (1.60 - 1.15));
  }

  // Largest-remainder integer allocation so displayed sub-scores sum to total.
  function allocateDisplay(melody, rhythm, completeness, total) {
    const parts = [
      { key: 'melody', val: melody, max: 70 },
      { key: 'rhythm', val: rhythm, max: 20 },
      { key: 'completeness', val: completeness, max: 10 },
    ].map(p => ({ ...p, floor: Math.min(p.max, Math.floor(p.val + 1e-9)), rem: p.val - Math.floor(p.val + 1e-9) }));
    let diff = total - parts.reduce((s, p) => s + p.floor, 0);
    if (diff > 0) {
      const order = [...parts].sort((a, b) => b.rem - a.rem);
      for (const p of order) {
        if (diff <= 0) break;
        if (p.floor < p.max) { p.floor++; diff--; }
      }
    } else if (diff < 0) {
      const order = [...parts].sort((a, b) => a.rem - b.rem);
      for (const p of order) {
        if (diff >= 0) break;
        if (p.floor > 0) { p.floor--; diff++; }
      }
    }
    return { melody: parts[0].floor, rhythm: parts[1].floor, completeness: parts[2].floor };
  }

  // A stable pitch transition, a new voiced run, or a marked dip and recovery
  // in energy is evidence for an attack. A score boundary alone never is.
  class Rhythm {
    constructor() {
      this.frames = [];
      this.maxGapMs = 0;
      this.droppedGaps = 0;
      this.interrupted = false;
    }

    sample(beat, midi, level, bpm, clarity = 1) {
      if (!Number.isFinite(beat) || beat < 0) return;
      const f = this.frames, t = Math.round(beat * 1000), unit = bpm / 60;
      if (f.length && t <= f[f.length - 1].t) {
        if (t === f[f.length - 1].t) return;
        while (f.length && f[f.length - 1].t >= t) f.pop();
      }
      if (f.length) {
        const dtMs = (t - f[f.length - 1].t) / Math.max(0.1, unit);
        if (dtMs > this.maxGapMs) this.maxGapMs = dtMs;
        if (dtMs > 350) this.droppedGaps++;
      }
      f.push({ t, midi, level, unit, clarity });
    }

    attacks() {
      const f = this.frames, attacks = [];
      let last = -1, peak = 0, dip = false;
      for (let i = 0; i < f.length - 2; i++) {
        const a = f[i], b = f[i + 1], c = f[i + 2];
        const prev = f[last], old = f[i - 2];
        // A 2048-sample pitch window can bridge short consonants. Watch
        // shorter RMS windows even while the YIN estimate is unvoiced.
        if (peak && a.level < peak * .32) dip = true;
        peak = Math.max(a.level, peak * .93);
        if (a.midi == null) continue;
        const restart = !prev || (i - last > 1 && a.t - prev.t >= 48 * a.unit) ||
          (dip && a.level > peak * .56 && a.level > .0025);
        const stable = b.midi != null && c.midi != null && c.t - a.t <= 115 * a.unit &&
          Math.abs(b.midi - c.midi) < .65 && Math.abs(a.midi - b.midi) < .8;
        const step = stable && prev && old?.midi != null &&
          Math.abs(median([a.midi, b.midi, c.midi]) - median([prev.midi, old.midi])) >= .72 &&
          Math.abs(old.midi - prev.midi) < .7;
        if ((restart || step) && stable) {
          if (!attacks.length || a.t - attacks.at(-1).t >= 68 * a.unit) attacks.push(a);
          dip = false;
        }
        if (stable || !restart) last = i;
      }
      return attacks;
    }

    extractEvents() {
      const f = this.frames, atk = this.attacks(), events = [];
      let k = 0;
      for (let idx = 0; idx < atk.length; idx++) {
        const a = atk[idx];
        const limit = idx + 1 < atk.length ? atk[idx + 1].t : Infinity;
        while (k < f.length && f[k].t < a.t) k++;
        let end = a.t, peakLevel = a.level || 0, lastVoicedIdx = k;
        const midis = [], clarities = [];
        for (let j = k; j < f.length && f[j].t < limit; j++) {
          const v = f[j];
          if (v.t - end > 75 * a.unit) break;
          if (v.level > peakLevel) peakLevel = v.level;
          if (v.midi != null) {
            end = v.t;
            lastVoicedIdx = j;
            midis.push(v.midi);
            clarities.push(v.clarity ?? 1);
          }
        }
        if (!midis.length) continue;
        // Include the duration of the final voiced frame up to the next sample (bounded by next attack).
        const nextFrameT = lastVoicedIdx + 1 < f.length ? f[lastVoicedIdx + 1].t : end;
        const frameSpan = Math.min(Math.max(0, nextFrameT - end), Math.round(35 * a.unit));
        const releaseEnd = Math.min(limit, end + frameSpan);
        // Trim brief initial/final glide or consonant frames to extract stable core pitch.
        let core = midis;
        if (midis.length >= 5) {
          const cut = Math.floor(midis.length * .15);
          if (midis.length - 2 * cut >= 3) core = midis.slice(cut, midis.length - cut);
        }
        const stableMidi = median(core);
        const duration = Math.max(1, releaseEnd - a.t);
        const confidence = clamp((midis.length / 4) * mean(clarities));
        events.push({
          start: a.t, end, duration, midi: stableMidi,
          frames: midis.length, peakLevel, confidence, unit: a.unit
        });
      }
      return events;
    }

    captureQuality(scope) {
      if (this.interrupted) {
        return { ok: false, code: 'interrupted', reason: '麦克风收音中断，请检查设备后重测。' };
      }
      if (!this.frames.length) {
        return { ok: true, code: null, reason: '' };
      }
      if (scope.length >= 6 && this.frames.length >= 2) {
        const obsBeatMs = this.frames.at(-1).t - this.frames[0].t;
        const unit = median(this.frames.map(f => f.unit)) || 1.5;
        const obsSec = obsBeatMs / (1000 * unit);
        const fps = obsSec > .5 ? this.frames.length / obsSec : 60;
        const expectedBeats = (scope.at(-1).s + scope.at(-1).d) - scope[0].s;
        const severeGaps = this.maxGapMs >= 800 || this.droppedGaps >= Math.max(3, Math.floor(obsSec / 4));
        const tooSparse = obsSec >= 3 && fps < 10 && obsBeatMs >= expectedBeats * 500;
        if (severeGaps || tooSparse) {
          return { ok: false, code: 'dropped', reason: '收音过程出现明显掉帧或卡顿，本次暂不出可排名总分，请重测。' };
        }
      }
      return { ok: true, code: null, reason: '' };
    }

    // Order-preserving DP comparing match, missed note, and extra attack.
    // Timing and order govern candidate matching; interval cue only breaks ties
    // with small weight so wrong pitches still align to their true positions.
    dpAlign(scope, events, scale, lag, wide = false) {
      const N = scope.length, K = events.length;
      const MISS = 1.0, EXTRA = .85;
      const cols = K + 1;
      const dp = new Float64Array((N + 1) * cols);
      const op = new Uint8Array((N + 1) * cols); // 1=miss, 2=extra, 3=match
      for (let i = 1; i <= N; i++) { dp[i * cols] = i * MISS; op[i * cols] = 1; }
      for (let j = 1; j <= K; j++) { dp[j] = j * EXTRA; op[j] = 2; }

      for (let i = 1; i <= N; i++) {
        const note = scope[i - 1];
        const pred = scale * note.s * 1000 + lag;
        const prevGap = i > 1 ? (note.s - scope[i - 2].s) * 1000 * scale : note.d * 1000 * scale;
        const nextGap = i < N ? (scope[i].s - note.s) * 1000 * scale : note.d * 1000 * scale;
        const row = i * cols, up = (i - 1) * cols;

        for (let j = 1; j <= K; j++) {
          let best = dp[up + j] + MISS, act = 1;
          const extra = dp[row + j - 1] + EXTRA;
          if (extra < best) { best = extra; act = 2; }

          const ev = events[j - 1];
          const diff = ev.start - pred;
          const err = Math.abs(diff);
          const localGap = diff < 0 ? prevGap : nextGap;
          const limit = Math.min(wide ? 620 : 480, Math.max(240, (wide ? .72 : .62) * localGap));
          if (err <= limit) {
            const timeCost = (err / limit) * .88;
            let pitchAux = 0;
            if (i > 1 && j > 1) {
              const scoreStep = (note.p - scope[i - 2].p) * 100;
              const sungStep = (ev.midi - events[j - 2].midi) * 100;
              const intErr = Math.abs(sungStep - scoreStep);
              if (intErr > 75) pitchAux = Math.min(.18, (intErr - 75) / 400 * .18);
            }
            const mCost = dp[up + j - 1] + timeCost + pitchAux;
            if (mCost < best) { best = mCost; act = 3; }
          }
          dp[row + j] = best;
          op[row + j] = act;
        }
      }

      const matchedEvent = Array(N).fill(null);
      const matchedIdx = Array(N).fill(-1);
      const used = new Uint8Array(K);
      let i = N, j = K, matchedCount = 0;
      while (i > 0 || j > 0) {
        const act = op[i * cols + j];
        if (act === 3 && i > 0 && j > 0) {
          matchedEvent[i - 1] = events[j - 1];
          matchedIdx[i - 1] = j - 1;
          used[j - 1] = 1;
          matchedCount++;
          i--; j--;
        } else if (act === 1 && i > 0) {
          i--;
        } else if (j > 0) {
          j--;
        } else {
          i--;
        }
      }
      const extraIndices = [];
      for (let e = 0; e < K; e++) if (!used[e]) extraIndices.push(e);
      return {
        matchedEvent, matchedIdx, extraIndices, matchedCount,
        totalCost: dp[N * cols + K], scale, lag
      };
    }

    match(scope, options = {}) {
      const { allowTempoFit = true } = options;
      const N = scope.length;
      const capture = this.captureQuality(scope);
      const events = this.extractEvents();
      if (!N || !events.length) {
        return {
          timing: Array(N).fill(null), rawDiffs: Array(N).fill(null),
          matchedEvents: Array(N).fill(null), extraAttacks: 0,
          uncertainRepeats: [], scale: 1, lag: 0, capture, ambiguous: false
        };
      }

      const estimateInitialLag = sc => {
        const offsets = [];
        for (let i = 0; i < N; i++) {
          const target = sc * scope[i].s * 1000;
          let best = null, bestErr = Infinity;
          for (const ev of events) {
            const err = Math.abs(ev.start - target);
            if (err < bestErr) { bestErr = err; best = ev; }
          }
          if (best && bestErr <= 360) offsets.push(best.start - target);
        }
        if (offsets.length < 2) return 0;
        return Math.round(Math.max(-350, Math.min(350, median(offsets))));
      };

      const scales = N >= 6
        ? (allowTempoFit ? [.88, .92, .95, .98, 1, 1.02, 1.05, 1.08, 1.12] : [.95, .98, 1, 1.02, 1.05])
        : [1];
      const candidates = scales.map(sc => {
        const lag0 = estimateInitialLag(sc);
        return this.dpAlign(scope, events, sc, lag0, true);
      });
      candidates.sort((a, b) => a.totalCost - b.totalCost || Math.abs(a.scale - 1) - Math.abs(b.scale - 1));
      const best = candidates[0];

      // Check for genuine multi-alignment conflict that would substantially alter scores.
      let ambiguous = false;
      if (N >= 8 && best.matchedCount >= 4) {
        for (let c = 1; c < candidates.length; c++) {
          const alt = candidates[c];
          if (Math.abs(alt.scale - best.scale) < .04) continue;
          if (alt.matchedCount < best.matchedCount - 1) continue;
          if (alt.totalCost > best.totalCost + Math.max(.6, N * .025)) continue;
          let diffNotes = 0;
          for (let i = 0; i < N; i++) if (alt.matchedIdx[i] !== best.matchedIdx[i]) diffNotes++;
          if (diffNotes >= Math.max(4, Math.ceil(N * .15))) {
            ambiguous = true;
            break;
          }
        }
      }

      // Pass 2: estimate global beat scale from well-separated matched pairs,
      // then estimate fixed latency lag, then re-align cleanly once.
      const pairs = [];
      for (let i = 0; i < N; i++) {
        if (best.matchedEvent[i]) pairs.push({ i, s: scope[i].s * 1000, t: best.matchedEvent[i].start });
      }
      let scale = 1;
      if (pairs.length >= 6) {
        const stride = Math.max(3, Math.floor(pairs.length / 3));
        const slopes = [];
        for (let a = 0; a + stride < pairs.length; a++) {
          const ds = pairs[a + stride].s - pairs[a].s;
          if (ds < 1500) continue;
          const dt = pairs[a + stride].t - pairs[a].t;
          if (dt > 0) slopes.push(dt / ds);
        }
        if (slopes.length) {
          const est = median(slopes);
          if (est >= .80 && est <= 1.25) scale = Math.abs(est - 1) < .004 ? 1 : est;
        }
      }
      const rawOffsets = pairs.map(p => p.t - scale * p.s);
      let lag = rawOffsets.length >= 2 ? Math.round(Math.max(-350, Math.min(350, median(rawOffsets)))) : 0;
      const finalDp = this.dpAlign(scope, events, scale, lag, false);

      // Refine lag from the final alignment without stretching real timestamps.
      const finalOffsets = [];
      for (let i = 0; i < N; i++) {
        const ev = finalDp.matchedEvent[i];
        if (ev) finalOffsets.push(ev.start - scale * scope[i].s * 1000);
      }
      if (finalOffsets.length >= 2) {
        lag = Math.round(Math.max(-350, Math.min(350, median(finalOffsets))));
      }

      const timing = Array(N).fill(null);
      const rawDiffs = Array(N).fill(null);
      let prevIdx = -1;
      for (let i = 0; i < N; i++) {
        const ev = finalDp.matchedEvent[i];
        if (!ev) continue;
        const start = Math.max(0, Math.round(ev.start - lag));
        const dur = Math.max(1, Math.round(ev.duration));
        if (prevIdx >= 0) {
          const prev = timing[prevIdx];
          if (start < prev[0]) continue;
          if (prev[0] + prev[1] > start) prev[1] = Math.max(1, start - prev[0]);
        }
        timing[i] = [start, dur];
        rawDiffs[i] = Math.round((ev.midi - scope[i].p) * 100);
        prevIdx = i;
      }

      // Flag unconfirmed repeated notes where steady voicing continued across the boundary.
      const uncertainRepeats = [];
      for (let i = 1; i < N; i++) {
        if (timing[i] || !finalDp.matchedEvent[i - 1]) continue;
        if (scope[i].tied) continue;
        if (scope[i].p !== scope[i - 1].p) continue;
        if (scope[i].s > scope[i - 1].s + scope[i - 1].d + .05) continue;
        const prevMidi = finalDp.matchedEvent[i - 1].midi;
        const winStart = scale * scope[i].s * 1000 + lag;
        const winEnd = scale * (scope[i].s + scope[i].d * .65) * 1000 + lag;
        let heldFrames = 0;
        for (const fr of this.frames) {
          if (fr.t < winStart) continue;
          if (fr.t > winEnd) break;
          if (fr.midi != null && Math.abs(fr.midi - prevMidi) <= .75) heldFrames++;
        }
        if (heldFrames >= 3) uncertainRepeats.push(i);
      }

      // Count confirmed extra vocal attacks within the active piece span.
      const spanStart = scale * scope[0].s * 1000 + lag - 200;
      const spanEnd = scale * (scope.at(-1).s + scope.at(-1).d) * 1000 + lag + 350;
      let extraAttacks = 0;
      for (const idx of finalDp.extraIndices) {
        const ev = events[idx];
        if (ev.start >= spanStart && ev.start <= spanEnd && ev.frames >= 3 && ev.duration >= 60 * ev.unit) {
          extraAttacks++;
        }
      }

      return {
        timing, rawDiffs, matchedEvents: finalDp.matchedEvent,
        extraAttacks, uncertainRepeats, scale, lag, capture, ambiguous
      };
    }

    // Legacy compatibility helper: returns a tempo-normalized view when alignment
    // supports a consistent tempo (even with a missed note).
    align(scope) {
      if (scope.length < 6 || scope[0].s !== 0) return null;
      const m = this.match(scope, { allowTempoFit: true });
      const matched = m.timing.filter(Boolean).length;
      if (matched < Math.max(4, Math.ceil(scope.length * .6))) return null;
      if (m.scale < .80 || m.scale > 1.25 || Math.abs(1 - m.scale) < .005) return null;
      const track = new Rhythm();
      track.frames = this.frames.map(v => ({
        ...v, t: Math.round((v.t - m.lag) / m.scale), unit: v.unit / m.scale
      }));
      track.scale = m.scale;
      track.lag = m.lag;
      return track;
    }

    measure(scope, cents) {
      const m = this.match(scope, { allowTempoFit: false });
      return m.timing.map((row, i) => cents[i] == null ? null : row);
    }
  }

  // Missing or unconfirmed notes contribute no credit. Average only observed
  // adjacent pairs, never bridge gaps, and apply coverage C = M / N once.
  function grade(cents, timing, scope, opts = 'relative') {
    const cfg = typeof opts === 'string' ? { mode: opts } : (opts || {});
    const mode = cfg.mode || 'relative';
    const extraAttacks = Math.max(0, Number.isInteger(cfg.extraAttacks) ? cfg.extraAttacks : 0);
    const strictTempo = !!cfg.strictTempo;
    const uncertainSet = new Set(cfg.uncertainRepeats || []);

    const n = scope.length;
    const confirmedIdx = [];
    for (let i = 0; i < n; i++) {
      if (cents[i] != null && (!timing || timing[i] != null)) confirmedIdx.push(i);
    }
    const M = confirmedIdx.length;
    const C = n ? M / n : 0;
    const confirmedCents = confirmedIdx.map(i => cents[i]);

    // P: relative/fixed pitch accuracy (40)
    const P = M ? mean(confirmedCents.map(credit)) : 0;

    // I: adjacent interval accuracy (25), never bridging missing/unconfirmed notes
    const pairCredits = [];
    for (let i = 1; i < n; i++) {
      if (cents[i] == null || cents[i - 1] == null) continue;
      if (timing && (!timing[i] || !timing[i - 1])) continue;
      let diff = cents[i] - cents[i - 1];
      if (mode === 'octave') diff = inOctave(diff);
      pairCredits.push(credit(diff));
    }
    const I = pairCredits.length ? mean(pairCredits) : 0;

    // K: key stability across symmetric front/mid/back thirds (5)
    let K = 0;
    if (M >= 3) {
      const w = Math.max(1, Math.floor(M / 3));
      const m1 = median(confirmedCents.slice(0, w));
      const m2 = median(confirmedCents.slice(w, M - w));
      const m3 = median(confirmedCents.slice(M - w));
      const span = mode === 'octave'
        ? Math.max(Math.abs(inOctave(m2 - m1)), Math.abs(inOctave(m3 - m2)), Math.abs(inOctave(m3 - m1)))
        : Math.max(m1, m2, m3) - Math.min(m1, m2, m3);
      K = credit(span);
    } else if (M === 2) {
      const diff = mode === 'octave' ? inOctave(confirmedCents[1] - confirmedCents[0]) : confirmedCents[1] - confirmedCents[0];
      K = credit(diff);
    }

    const pitch = (n === 1 ? 70 : 40) * P * C;
    const interval = n === 1 ? 0 : 25 * I * C;
    const tuning = n > 1 ? 5 * K * C : 0;
    const melody = pitch + interval + tuning;

    if (!timing) {
      const score = Math.round(melody * 100 / 70);
      return {
        valid: M, confirmed: M, hits: M, coverage: C,
        pitch, interval, tuning, melody, score,
        display: { melody: score, rhythm: 0, completeness: 0 },
        quality: { P, I, K }
      };
    }

    const issues = [];
    const ratios = [], steps = [];
    for (let i = 0; i < n; i++) {
      const note = scope[i], row = timing[i];
      if (uncertainSet.has(i) || (cents[i] != null && !row && i > 0 && note.p === scope[i - 1].p && !note.tied)) {
        issues.push({ i, reason: '未确认第二次起音' });
        continue;
      }
      if (cents[i] != null && !row) {
        issues.push({ i, reason: '起音未分清' });
        continue;
      }
      if (!row || cents[i] == null) continue;
      if (i > 0 && cents[i - 1] != null && timing[i - 1]) {
        const expectedDt = 1000 * (note.s - scope[i - 1].s);
        if (expectedDt > 0) {
          const ratio = (row[0] - timing[i - 1][0]) / expectedDt;
          ratios.push(ratio);
          steps.push({ ratio, i });
        }
      }
    }

    const tempo = ratios.length ? median(ratios) : 1;
    const refTempo = strictTempo ? 1 : tempo;

    // A: adjacent onset spacing (9), <=12% full, >=55% zero
    const spacing = steps.map(({ ratio, i }) => {
      const deviation = ratio / tempo - 1;
      if (Math.abs(deviation) > .22) issues.push({ i, reason: deviation < 0 ? '起音偏早' : '起音偏晚' });
      return fall(Math.abs(deviation), .12, .55);
    });
    const A = spacing.length ? mean(spacing) : 0;

    // D: non-final note duration and written rests (8)
    // 0.70–1.15 full, 0.35 or 1.60 zero; rest uses min(durQ, restRatio).
    const lengths = [];
    for (let i = 0; i < n; i++) {
      if (n > 1 && i === n - 1) continue; // Final note evaluated in F only.
      const row = timing[i];
      if (cents[i] == null || !row) continue;
      const note = scope[i];
      const expectedDur = 1000 * note.d * refTempo;
      const frac = row[1] / expectedDur;
      let q = durationCredit(frac, note.d);
      const shortWarn = note.d <= .35 ? .42 : .58;
      if (frac < shortWarn) issues.push({ i, reason: '提前收音' });
      else if (frac > 1.32) issues.push({ i, reason: '拖音过长' });
      if (i + 1 < n && cents[i + 1] != null && timing[i + 1]) {
        const writtenRest = scope[i + 1].s - (note.s + note.d);
        if (writtenRest > .05) {
          const actualSilence = Math.max(0, (timing[i + 1][0] - (row[0] + row[1])) / 1000);
          const restRatio = clamp(actualSilence / (writtenRest * refTempo));
          if (restRatio < .70) issues.push({ i, reason: '休止不够' });
          q = Math.min(q, restRatio);
        }
      }
      lengths.push(q);
    }
    const D = lengths.length ? mean(lengths) : 0;

    // S: tempo stability across phrases (3), <=5% full, >=20% zero
    // Non-ranked mock compares each phrase against whole-piece tempo;
    // ranked / original-speed compares each phrase against prescribed tempo (1.0).
    let S = 0;
    if (ratios.length >= 1) {
      if (strictTempo) {
        const segCount = ratios.length >= 4 ? Math.min(4, Math.max(2, Math.floor(ratios.length / 4))) : 1;
        const segCredits = [];
        for (let s = 0; s < segCount; s++) {
          const a = Math.floor(s * ratios.length / segCount);
          const b = Math.floor((s + 1) * ratios.length / segCount);
          const segMed = median(ratios.slice(a, b));
          segCredits.push(fall(Math.abs(segMed - 1), .05, .20));
        }
        S = mean(segCredits);
      } else if (ratios.length >= 2) {
        const segCount = Math.min(4, Math.max(2, Math.floor(ratios.length / 4)));
        const segCredits = [];
        for (let s = 0; s < segCount; s++) {
          const a = Math.floor(s * ratios.length / segCount);
          const b = Math.floor((s + 1) * ratios.length / segCount);
          const segMed = median(ratios.slice(a, b));
          segCredits.push(fall(Math.abs(segMed / tempo - 1), .05, .20));
        }
        S = mean(segCredits);
      }
    }

    // L: continuity (6) — only consecutive confirmed notes count as extra breaks;
    // gaps already accounted for by missed notes are NOT double-counted.
    let breaks = 0;
    for (let i = 1; i < n; i++) {
      if (cents[i] == null || !timing[i] || cents[i - 1] == null || !timing[i - 1]) continue;
      const prev = scope[i - 1], curr = scope[i];
      const writtenRest = Math.max(0, curr.s - (prev.s + prev.d));
      const actualSilence = Math.max(0, (timing[i][0] - (timing[i - 1][0] + timing[i - 1][1])) / 1000);
      const extraPause = actualSilence - writtenRest * refTempo;
      if (extraPause > 1.0 * refTempo) {
        breaks++;
        issues.push({ i, reason: '额外停顿' });
      }
    }
    const continuityPenalty = Math.min(6, breaks * 2 + extraAttacks * .5);
    const L = (6 - continuityPenalty) / 6;

    // F: ending (4) — full if last note confirmed & >=50% duration, half if short, 0 if missing.
    let F = 0, reachedEnd = false;
    const lastIdx = n - 1;
    if (lastIdx >= 0 && cents[lastIdx] != null && timing[lastIdx]) {
      const minHalf = 500 * scope[lastIdx].d * refTempo;
      if (timing[lastIdx][1] >= minHalf) {
        F = 1;
        reachedEnd = true;
      } else {
        F = .5;
        issues.push({ i: lastIdx, reason: '提前收音' });
      }
    }

    const spacingScore = C * 9 * A;
    const sustain = C * 8 * D;
    const steadiness = C * 3 * S;
    const rhythm = spacingScore + sustain + steadiness;
    const continuous = C * 6 * L;
    const finishScore = C * 4 * F;
    const completeness = continuous + finishScore;
    const score = Math.round(melody + rhythm + completeness);
    const display = allocateDisplay(melody, rhythm, completeness, score);

    return {
      score, valid: M, confirmed: M, hits: M, coverage: C,
      pitch, interval, tuning, melody,
      rhythm, spacingScore, sustain, steadiness,
      completeness, continuous, finishScore,
      breaks, extraAttacks, reachedEnd, tempo, issues, display,
      quality: { P, I, K, A, D, S, L, F }
    };
  }

  function validTiming(timing, cents, scope) {
    if (!Array.isArray(timing) || timing.length !== scope.length) return false;
    let end = -1;
    const max = Math.round((scope.at(-1).s + scope.at(-1).d) * 1000);
    const maxAllowed = Math.round(max * 1.30) + 2500;
    return timing.every((row, i) => {
      if (row === null) return true;
      if (cents[i] === null || !Array.isArray(row) || row.length !== 2) return false;
      const [start, d] = row;
      if (!Number.isInteger(start) || !Number.isInteger(d) || start < 0 || start < end || d < 1 ||
          start + d > maxAllowed ||
          Math.abs(start - scope[i].s * 1000) > Math.max(900, Math.round(scope[i].s * 1000 * .26) + 600)) {
        return false;
      }
      end = start + d;
      return true;
    });
  }

  const api = { version, Rhythm, grade, validTiming, credit, durationCredit, allocateDisplay };
  if (typeof module !== 'undefined') module.exports = api;
  else window.SightReading = api;
})();
