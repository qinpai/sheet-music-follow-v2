const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../player.js'), 'utf8');
const boot = source.lastIndexOf('  boot().then(');
assert.ok(boot >= 0, 'Expected the browser boot call');
const player = new vm.Script(
  source.slice(0, boot) + 'Object.assign(window, { loadKit, prefetchKit, play, S });\n})();',
  { filename: 'player.js' },
);

const urlFor = voice => 'samples/' + voice + '.json?v=20261211v16';

function setup(respond, beforeDecode) {
  const requests = [];
  const decoded = [];
  const inspected = [];
  const context = { created: 0, resumes: 0 };
  const loading = new Set();
  const button = {
    classList: { toggle: (name, on) => on ? loading.add(name) : loading.delete(name) },
    setAttribute() {},
  };
  const sounds = [];
  let active = 0;
  let peak = 0;
  const window = {
    AudioContext: class {
      state = 'running';
      currentTime = 10;
      constructor() { context.created++; }
      async resume() { context.resumes++; this.state = 'running'; }
      createGain() { return { gain: {}, connect() {} }; }

      async decodeAudioData(bytes) {
        active++;
        peak = Math.max(peak, active);
        const sample = Buffer.from(bytes);
        try {
          await new Promise(resolve => setImmediate(resolve));
          await beforeDecode?.(sample);
          decoded.push(sample);
          return sample;
        } finally {
          active--;
        }
      }
    },
  };
  player.runInNewContext({
    atob,
    window,
    PracticeAudio: {
      rememberSample: (sample, meta, format, peak) => inspected.push({ sample, meta, format, peak }),
      room: () => ({}),
      sound: (...args) => { sounds.push(args); return { end: args[5] + args[6] }; },
    },
    document: { querySelector: () => button },
    setTimeout,
    setInterval: () => 1,
    cancelAnimationFrame() {},
    requestAnimationFrame: () => 1,
    fetch: async (...args) => {
      requests.push(args);
      return respond(args[0]);
    },
  });
  return { ...window, requests, decoded, inspected, context, loading, sounds, peak: () => peak };
}

for (const [voice, count] of [['piano', 11], ['jennifer', 36]]) {
  test(`loads all ${voice} JSON samples with at most six concurrent decodes`, async () => {
    const body = readFileSync(require.resolve(`../samples/${voice}.json`), 'utf8');
    const { entries, meta, format, peaks } = JSON.parse(body);
    const harness = setup(() => new Response(body));
    const [kit, concurrentKit] = await Promise.all([
      harness.loadKit(voice), harness.loadKit(voice),
    ]);
    assert.equal(concurrentKit, kit);
    assert.equal(kit.complete, true);
    assert.equal(kit.bufs.size, count);
    assert.deepEqual([...kit.list], Object.keys(entries).map(Number));
    for (const [pitch, encoded] of Object.entries(entries)) {
      assert.deepEqual(kit.bufs.get(Number(pitch)), Buffer.from(encoded, 'base64'));
    }
    assert.deepEqual(harness.requests, [[urlFor(voice)]]);
    assert.deepEqual(harness.inspected.map(item => item.sample), harness.decoded);
    for (const [pitch, sample] of kit.bufs) {
      const analysis = harness.inspected.find(item => item.sample === sample);
      assert.equal(analysis.format, format);
      assert.deepEqual(analysis.meta && [...analysis.meta], meta?.[pitch] || null);
      assert.equal(analysis.peak, peaks?.[pitch]);
    }
    assert.equal(harness.peak(), 6);
  });
}

for (const status of [204, 206, 404, 500]) {
  test(`rejects HTTP ${status} without parsing or requesting loose samples`, async () => {
    let parsed = false;
    const harness = setup(() => ({ status, json: () => { parsed = true; } }));
    const kit = await harness.loadKit('jennifer');
    assert.equal(parsed, false);
    assert.equal(kit.complete, false);
    assert.equal(kit.bufs.size, 0);
    assert.deepEqual(harness.requests, [[urlFor('jennifer')]]);
  });
}

for (const [name, respond] of [
  ['a network failure', () => { throw new TypeError('Failed to fetch'); }],
  ['invalid JSON', () => new Response('{')],
  ['an invalid index', () => Response.json({ format: 'wav', entries: [] })],
  ['invalid Base64', () => Response.json({ format: 'wav', entries: { 48: '%%%' } })],
]) {
  test(`does not request loose files after ${name}`, async () => {
    const harness = setup(respond);
    const kit = await harness.loadKit('jennifer');
    assert.equal(kit.complete, false);
    assert.equal(kit.bufs.size, 0);
    assert.deepEqual(harness.requests, [[urlFor('jennifer')]]);
  });
}

const vocalPitches = Array.from({ length: 36 }, (_, i) => 48 + i);
const makePack = pitches => Response.json({
  format: 'mp3',
  entries: Object.fromEntries(pitches.map(pitch => [pitch, Buffer.of(pitch).toString('base64')])),
});

test('returns after priority pitches and then fills all 36 vocal pitches in pairs', { timeout: 2000 }, async () => {
  const priority = [72, 65, 60];
  let release;
  let startBackground;
  const gate = new Promise(resolve => { release = resolve; });
  const backgroundStarted = new Promise(resolve => { startBackground = resolve; });
  const background = [];
  const harness = setup(() => makePack(vocalPitches), sample => {
    if (priority.includes(sample[0]) || sample[0] === 83) return;
    background.push(sample[0]);
    startBackground();
    return gate;
  });
  const kit = await harness.loadKit('jennifer', [...priority, 65]);
  assert.deepEqual([...kit.list], [60, 65, 72]);
  assert.equal(kit.complete, false);
  try {
    await backgroundStarted;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(background, [48, 49]);
    // A later priority request can complete while the first background pair is blocked.
    assert.equal(await harness.loadKit('jennifer', [83]), kit);
    assert.deepEqual([...kit.list], [60, 65, 72, 83]);
  } finally {
    release();
  }
  await kit.background;
  assert.equal(kit.complete, true);
  assert.deepEqual([...kit.list], vocalPitches);
  assert.equal(harness.decoded.length, 36);
  assert.deepEqual(harness.requests, [[urlFor('jennifer')]]);
});

test('prefetch parses once without an AudioContext, then a keyboard note decodes one nearest sample', async () => {
  let parses = 0;
  const harness = setup(() => ({
    status: 200,
    json: () => { parses++; return makePack([57, 60, 63]).json(); },
  }));
  const [pack, shared] = await Promise.all([harness.prefetchKit('piano'), harness.prefetchKit('piano')]);
  assert.equal(pack, shared);
  assert.equal(parses, 1);
  assert.equal(harness.context.created, 0);
  assert.equal(harness.context.resumes, 0);
  assert.equal(await harness.SMF.note(62, .3), true);
  assert.deepEqual(harness.decoded.map(sample => sample[0]), [63]);
  assert.equal(harness.sounds[0][5], 10.012);
  assert.deepEqual(harness.requests, [[urlFor('piano')]]);
  await harness.loadKit('piano');
  assert.equal(harness.decoded.length, 3);
});

test('cold play shows loading and schedules the first note 50 ms ahead after the priority decode', async () => {
  const harness = setup(() => makePack([57, 60, 63, 66]));
  Object.assign(harness.S, { notes: [{ p: 62, s: 0, d: 1, index: 0 }], keyDoPc: 0, totalBeats: 4 });
  await harness.prefetchKit('piano');
  const playing = harness.play(false);
  assert.ok(harness.loading.has('loading'));
  await playing;
  assert.equal(harness.loading.size, 0);
  assert.deepEqual(harness.decoded.map(sample => sample[0]), [60, 63]);
  assert.equal(harness.sounds[0][5], 10.05);
  assert.deepEqual(harness.requests, [[urlFor('piano')]]);
  await harness.loadKit('piano');
});

test('warmed play needs no extra request or decode and schedules immediately', async () => {
  const harness = setup(() => makePack([60, 63, 66]));
  Object.assign(harness.S, { notes: [{ p: 62, s: 0, d: 1, index: 0 }], keyDoPc: 0, totalBeats: 4 });
  await harness.prefetchKit('piano');
  await harness.loadKit('piano', [60, 62]);
  const playing = harness.play(false);
  assert.equal(harness.loading.size, 0);
  await playing;
  assert.deepEqual(harness.decoded.map(sample => sample[0]), [60, 63]);
  assert.equal(harness.sounds[0][5], 10.05);
  assert.deepEqual(harness.requests, [[urlFor('piano')]]);
  await harness.loadKit('piano');
});

test('priority vocal decode uses the relative degree before the rest of the range is ready', async () => {
  const harness = setup(() => makePack(vocalPitches));
  Object.assign(harness.S, { doPc: 2, voice: 'jennifer' });
  assert.ok(await harness.SMF.note(62, .3));
  assert.deepEqual(harness.decoded.map(sample => sample[0]), [60]);
  assert.equal(harness.sounds[0][3], 2 ** (2 / 12));
  await harness.loadKit('jennifer');
});

test('cached vocal metadata aligns with a local decoded attack and keeps the vowel offset', () => {
  const audio = vm.runInNewContext(
    readFileSync(require.resolve('../audio.js'), 'utf8') + '\nPracticeAudio;',
  );
  const pcm = new Float32Array(1000);
  pcm[25] = .01;
  pcm[43] = .2;
  pcm[83] = .4;
  const buffer = { getChannelData: () => pcm, sampleRate: 1000 };
  audio.rememberSample(buffer, [.018, .058, 1.2], 'mp3', .9);
  const { onset, vowelAt, gain } = audio.inspect(buffer);
  assert.equal(onset, .043);
  assert.ok(Math.abs(vowelAt - .083) < 1e-10);
  assert.equal(gain, 1.2);
});
