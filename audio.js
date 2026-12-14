/* Shared sample analysis, vocal envelopes and parallel room sends. */
const PracticeAudio = (() => {
  const samples = new WeakMap();
  function inspect(buffer) {
    if (samples.has(buffer)) return samples.get(buffer);
    const pcm = buffer.getChannelData(0), hz = buffer.sampleRate;
    let peak = 0;
    for (const value of pcm) peak = Math.max(peak, Math.abs(value));
    const first = Math.max(0, pcm.findIndex(v => Math.abs(v) >= peak * .02));
    let vowel = first;
    while (vowel < pcm.length - 1 && Math.abs(pcm[vowel]) < peak * .25) vowel++;
    const lo = Math.min(pcm.length - 1, vowel + Math.round(.12 * hz));
    const hi = Math.min(pcm.length, lo + Math.round(.45 * hz));
    let energy = 0;
    for (let i = lo; i < hi; i++) energy += pcm[i] * pcm[i];
    const rms = Math.sqrt(energy / (hi - lo));
    const meta = { onset: first / hz, vowelAt: vowel / hz,
      gain: Math.max(.65, Math.min(1.5, .26 / (rms || .26))) };
    samples.set(buffer, meta);
    return meta;
  }

  function rememberSample(buffer, values, format, referencePeak) {
    if (!values) { inspect(buffer); return; }
    let [onset, vowelAt, gain] = values;
    if (format === 'mp3') {
      const pcm = buffer.getChannelData(0), hz = buffer.sampleRate;
      // Decoder padding varies. Measure the attack near the original onset,
      // then carry the same time shift into the precomputed vowel position.
      const from = Math.max(0, Math.floor((onset - .008) * hz));
      const to = Math.min(pcm.length, Math.ceil((onset + .045) * hz));
      let peak = referencePeak;
      if (!Number.isFinite(peak)) {
        const peakEnd = Math.min(pcm.length, Math.ceil((vowelAt + .085) * hz));
        peak = 0;
        for (let i = from; i < peakEnd; i++) peak = Math.max(peak, Math.abs(pcm[i]));
      }
      if (peak) {
        for (let i = from; i < to; i++) {
          if (Math.abs(pcm[i]) < peak * .02) continue;
          vowelAt += i / hz - onset;
          onset = i / hz;
          break;
        }
      }
    }
    samples.set(buffer, { onset, vowelAt, gain });
  }

  function room(ctx, master) {
    const length = Math.ceil(ctx.sampleRate * .55);
    const ir = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const channel = ir.getChannelData(c);
      for (let i = 0; i < length; i++) channel[i] = (Math.random()*2-1) * Math.exp(-7*i/length);
    }
    const reverb = ctx.createConvolver(), hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter();
    reverb.buffer = ir;
    hp.type = 'highpass'; hp.frequency.value = 210;
    lp.type = 'lowpass'; lp.frequency.value = 4300;
    hp.connect(lp).connect(reverb).connect(master);
    function bus(wet) {
      const input = ctx.createGain(), send = ctx.createGain();
      input.connect(master);
      send.gain.value = wet;
      input.connect(send).connect(hp);
      return input;
    }
    return { piano: bus(.07), vocal: bus(.11) };
  }

  function preRoll(buffer, rate, limit) {
    const meta = inspect(buffer);
    return Math.max(0, Math.min((meta.vowelAt - meta.onset) / rate, .075, limit));
  }

  function sound(ctx, bus, buffer, rate, level, beatTime, duration, vocal, advance, tail, blend = {}) {
    const meta = inspect(buffer);
    const pre = vocal ? preRoll(buffer, rate, Math.min(advance, beatTime - ctx.currentTime)) : 0;
    const start = Math.max(ctx.currentTime, beatTime - pre);
    const offset = vocal ? Math.max(meta.onset, meta.vowelAt-pre*rate) : meta.onset;
    let end = beatTime + duration + tail;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    const sampleEnd = start + (buffer.duration - offset) / rate;
    const naturalEnd = vocal && end > sampleEnd;
    const loop = naturalEnd && findLoop(buffer, meta);
    if (loop) {
      // Crossfade the stable vowel into the samples immediately before the loop starts.
      if (!meta.sustain) {
        const hz = buffer.sampleRate;
        const copy = ctx.createBuffer(buffer.numberOfChannels, buffer.length, hz);
        const a = Math.round(loop.start*hz), b = Math.round(loop.end*hz);
        const fade = Math.min(a, Math.round(.04*hz));
        for (let ch=0; ch<buffer.numberOfChannels; ch++) {
          const pcm = copy.getChannelData(ch);
          pcm.set(buffer.getChannelData(ch));
          for (let i=0; i<fade; i++) {
            const t = (1-Math.cos(Math.PI*i/(fade-1)))/2;
            pcm[b-fade+i] = (1-t)*pcm[b-fade+i]+t*pcm[a-fade+i];
          }
        }
        meta.sustain = copy;
      }
      src.loop = true;
      src.loopStart = loop.start;
      src.loopEnd = loop.end;
    }
    src.buffer = loop ? meta.sustain : buffer;
    end = Math.max(start + .025, loop ? end : Math.min(end, sampleEnd));
    src.playbackRate.value = rate;
    const gain = level * (vocal ? meta.gain : 1);
    const attack = Math.max(.003, Math.min(vocal ? .024 : .006, (end-start)/3));
    const release = Math.max(.005, Math.min(
      naturalEnd ? .14 : (tail > 0 && vocal ? tail + (blend.nextPre || 0) : .045),
      end-start-attack-.002));
    const rise = new Float32Array(24), fall = new Float32Array(24);
    for (let i = 0; i < rise.length; i++) {
      rise[i] = gain*Math.sin(Math.PI*.5*i/23);
      fall[i] = gain*Math.cos(Math.PI*.5*i/23);
    }
    fall[fall.length - 1] = 0;
    g.gain.setValueCurveAtTime(rise,start,attack);
    g.gain.setValueCurveAtTime(fall,end-release,release);
    g.gain.setValueAtTime(0, end + .001);
    src.connect(g);
    let mix;
    if (vocal && blend.incoming) {
      // Complement the previous vowel's cosine fade through this consonant and vowel.
      mix = ctx.createGain();
      const curve = Float32Array.from(rise, (_, i) => Math.sin(Math.PI * .5 * i / 23));
      mix.gain.setValueCurveAtTime(curve, start, pre + .048);
      g.connect(mix).connect(bus);
    } else g.connect(bus);
    src.onended = () => { try { src.disconnect(); g.disconnect(); mix?.disconnect(); } catch {} };
    src.start(start,offset); src.stop(end + .005);
    return { src, g, end };
  }

  function findLoop(buffer, meta) {
    if (meta.loop !== undefined) return meta.loop;
    const pcm = buffer.getChannelData(0), hz = buffer.sampleRate;
    const startIdx = Math.min(pcm.length - 1, Math.floor((meta.vowelAt + .18) * hz));
    const endIdx = Math.max(startIdx, Math.floor((buffer.duration - .14) * hz));
    if (endIdx - startIdx < Math.floor(.24 * hz)) { meta.loop = null; return null; }
    const upZero = (from, to) => {
      for (let i = Math.max(1, from); i < to; i++) {
        if (pcm[i - 1] <= 0 && pcm[i] > 0) return i;
      }
      return -1;
    };
    const a = upZero(startIdx, Math.min(endIdx, startIdx + Math.floor(.08 * hz)));
    const b = upZero(Math.max(startIdx + Math.floor(.22 * hz), endIdx - Math.floor(.08 * hz)), endIdx);
    meta.loop = (a > 0 && b > a + Math.floor(.16 * hz)) ? { start: a / hz, end: b / hz } : null;
    return meta.loop;
  }

  function hold(ctx, bus, buffer, rate, level, vocal, maxSec = 8) {
    const meta = inspect(buffer);
    const start = ctx.currentTime + .006;
    const offset = meta.onset;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    let maxEnd = start + (buffer.duration - offset) / rate;
    if (vocal) {
      const loop = findLoop(buffer, meta);
      if (loop) {
        src.loop = true;
        src.loopStart = loop.start;
        src.loopEnd = loop.end;
        maxEnd = start + maxSec;
      }
    }
    const gain = level * (vocal ? meta.gain : 1);
    const attack = vocal ? .022 : .006;
    const rise = new Float32Array(24);
    for (let i = 0; i < rise.length; i++) rise[i] = gain * Math.sin(Math.PI * .5 * i / 23);
    g.gain.setValueCurveAtTime(rise, start, attack);
    src.connect(g).connect(bus);
    let stopped = false;
    const event = { src, g, end: maxEnd };
    src.onended = () => {
      stopped = true;
      event.end = ctx.currentTime;
      try { src.disconnect(); g.disconnect(); } catch {}
    };
    src.start(start, offset);
    if (src.loop) src.stop(maxEnd + .06);
    event.release = (relSec) => {
      if (stopped) return;
      stopped = true;
      const now = Math.max(start + .018, ctx.currentTime);
      const rel = Math.max(.025, relSec || (vocal ? .07 : .095));
      try {
        if (g.gain.cancelAndHoldAtTime) g.gain.cancelAndHoldAtTime(now);
        else {
          const cur = g.gain.value;
          g.gain.cancelScheduledValues(now);
          g.gain.setValueAtTime(cur, now);
        }
        g.gain.linearRampToValueAtTime(0.0001, now + rel);
      } catch {}
      event.end = now + rel;
      try { src.stop(now + rel + .015); } catch {}
    };
    return event;
  }

  return { inspect, rememberSample, preRoll, room, sound, hold };
})();
