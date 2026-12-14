/* A round has one tuning offset. Never re-tune each note to the singer. */
(function () {
  'use strict';
  const median = values => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const i = sorted.length >> 1;
    return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
  };
  const inOctave = cents => ((cents + 600) % 1200 + 1200) % 1200 - 600;
  const tolerance = 60;
  const minFrames = 3;

  function earliestPhrase(rawOffsets) {
    for (let i = 0; i <= rawOffsets.length - 3; i++) {
      const a = rawOffsets[i], b = rawOffsets[i + 1], c = rawOffsets[i + 2];
      if (Math.max(a, b, c) - Math.min(a, b, c) <= 65) return median([a, b, c]);
    }
    for (let i = 0; i <= rawOffsets.length - 2; i++) {
      if (Math.abs(rawOffsets[i + 1] - rawOffsets[i]) <= 65) {
        return (rawOffsets[i] + rawOffsets[i + 1]) / 2;
      }
    }
    return rawOffsets[0];
  }

  // Whole-piece single-key estimation: one vote per reliably matched note.
  // When two separated pitch clusters have comparable support, anchor to the
  // earliest stable phrase instead of averaging into an unsung middle key.
  function resolveOffset(rawOffsets, mode = 'relative') {
    if (mode !== 'relative') return { offset: 0, keyChanged: false };
    const n = rawOffsets.length;
    if (!n) return { offset: null, keyChanged: false };
    if (n < 3) return { offset: Math.round(rawOffsets[0]), keyChanged: false };

    const sorted = [...rawOffsets].sort((a, b) => a - b);
    const minGroup = Math.max(2, Math.floor(n * 0.35));
    let bestK = -1, bestGap = -1;
    for (let k = minGroup; k <= n - minGroup; k++) {
      const gap = sorted[k] - sorted[k - 1];
      if (gap > bestGap) { bestGap = gap; bestK = k; }
    }
    if (bestK > 0 && bestGap >= 90) {
      const left = sorted.slice(0, bestK);
      const right = sorted.slice(bestK);
      const medL = median(left), medR = median(right);
      const madL = median(left.map(v => Math.abs(v - medL)));
      const madR = median(right.map(v => Math.abs(v - medR)));
      const comparable = Math.abs(left.length - right.length) <= Math.max(2, Math.ceil(n * 0.25));
      if (comparable && madL <= 45 && madR <= 45 && medR - medL >= 120) {
        const anchor = earliestPhrase(rawOffsets);
        const chosen = Math.abs(anchor - medL) <= Math.abs(anchor - medR) ? medL : medR;
        return { offset: Math.round(chosen), keyChanged: true };
      }
    }

    let keyChanged = false;
    if (n >= 6) {
      const t1 = Math.max(1, Math.floor(n / 3));
      const t2 = Math.max(t1 + 1, Math.floor(2 * n / 3));
      const m1 = median(rawOffsets.slice(0, t1));
      const m2 = median(rawOffsets.slice(t1, t2));
      const m3 = median(rawOffsets.slice(t2));
      keyChanged = Math.max(m1, m2, m3) - Math.min(m1, m2, m3) >= 100;
    }
    return { offset: Math.round(median(sorted)), keyChanged };
  }

  class Melody {
    constructor(mode = 'relative') {
      this.mode = mode;
      this.offset = mode === 'relative' ? null : 0;
      this.anchoredWait = false;
      this.records = new Map();
      this.anchor = [];
    }

    // The first stable sustained sound sets the key in self-paced practice.
    // An uninterrupted window is required, including after a change of target.
    anchorWait(index, diff, now) {
      if (this.offset !== null) return;
      const first = this.anchor[0], last = this.anchor[this.anchor.length - 1];
      if (first && (first.index !== index || now - last.now > 90 || Math.abs(diff - first.diff) > 45)) {
        this.anchor = [];
      }
      this.anchor.push({ index, diff, now });
      if (this.anchor.length >= 4 && now - this.anchor[0].now >= 100) {
        this.offset = Math.round(median(this.anchor.map(a => a.diff)));
        this.anchoredWait = true;
        this.anchor = [];
      }
    }

    // Only the first stable attempt earns a score. Corrections still advance the cursor.
    waitAttempt(target, diff, now) {
      const error = this.error(diff);
      if (error === null) return null;
      const ok = Math.abs(error) <= tolerance;
      let run = this.hold;
      if (!run || run.index !== target.index || now - run.last > 90 ||
          run.ok !== ok || Math.abs(this.error(diff - run.first, 0)) > 45) {
        run = this.hold = { index: target.index, start: now, first: diff, ok, samples: [] };
      }
      run.last = now;
      if (run.samples.length < 60) run.samples.push(diff);
      if (run.samples.length < minFrames || now - run.start < 95) return null;
      if (!this.records.has(target.index)) {
        this.records.set(target.index, { ...target, samples: run.samples.slice() });
        return ok ? 'hit' : 'miss';
      }
      return ok ? 'hit' : null;
    }

    record(target, diff) {
      let rec = this.records.get(target.index);
      if (!rec) {
        rec = { ...target, samples: [] };
        this.records.set(target.index, rec);
      }
      rec.samples.push(diff);
      // Provisional real-time key for live accompaniment and gauge only.
      if (this.offset === null && rec.samples.length === minFrames) {
        const initial = [...this.records.values()].filter(r => r.samples.length >= minFrames);
        if (initial.length >= 3) {
          this.offset = Math.round(median(initial.slice(0, 3).map(r => median(r.samples))));
        }
      }
    }

    error(diff, offset = this.offset) {
      if (offset === null) return null;
      return Math.round(this.mode === 'octave' ? inOctave(diff) : diff - offset);
    }

    result() {
      const valid = [...this.records.values()]
        .filter(r => r.samples.length >= minFrames)
        .sort((a, b) => a.index - b.index);
      if (!valid.length || (this.mode === 'relative' && valid.length < 2)) return null;
      const rawPerNote = valid.map(r => median(r.samples));
      let offset, keyChanged = false;
      if (this.anchoredWait && this.offset !== null) {
        offset = this.offset;
      } else {
        const resolved = resolveOffset(rawPerNote, this.mode);
        offset = resolved.offset;
        keyChanged = resolved.keyChanged;
      }
      const notes = valid.map(r => {
        const samples = r.samples.map(v => this.error(v, offset));
        const cents = Math.round(median(samples));
        return { ...r, cents, ok: Math.abs(cents) <= tolerance };
      });
      const intervals = [];
      for (let i = 1; i < notes.length; i++) {
        const a = notes[i - 1], b = notes[i];
        if (a.index + 1 !== b.index) continue;
        const error = this.error(b.cents - a.cents, 0);
        intervals.push({ from: a.index, to: b.index, bar: b.bar, error, ok: Math.abs(error) <= tolerance });
      }
      return { notes, offset, intervals, keyChanged };
    }
  }

  // Evaluate already-matched vocal events (one raw cent offset per matched note).
  Melody.fromMatched = function (items, mode = 'relative') {
    const valid = items.filter(x => x && Number.isFinite(x.rawDiff)).sort((a, b) => a.index - b.index);
    if (!valid.length || (mode === 'relative' && valid.length < 2)) return null;
    const { offset, keyChanged } = resolveOffset(valid.map(x => x.rawDiff), mode);
    const errOf = diff => Math.round(mode === 'octave' ? inOctave(diff) : diff - offset);
    const notes = valid.map(x => {
      const cents = errOf(x.rawDiff);
      return { ...x, cents, ok: Math.abs(cents) <= tolerance };
    });
    const intervals = [];
    for (let i = 1; i < notes.length; i++) {
      const a = notes[i - 1], b = notes[i];
      if (a.index + 1 !== b.index) continue;
      const diff = b.cents - a.cents;
      const error = Math.round(mode === 'octave' ? inOctave(diff) : diff);
      intervals.push({ from: a.index, to: b.index, bar: b.bar, error, ok: Math.abs(error) <= tolerance });
    }
    return { notes, offset, intervals, keyChanged };
  };

  Melody.resolveOffset = resolveOffset;
  if (typeof module !== 'undefined') module.exports = Melody;
  else window.Melody = Melody;
})();
