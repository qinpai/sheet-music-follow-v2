// Start serve.py first. This test replaces getUserMedia before opening the app.
const assert = require('node:assert/strict');

async function verify(browser, base) {
  const page = await browser.newPage({serviceWorkers:'block',hasTouch:true,viewport:{width:1366,height:820}});
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror',e => errors.push(e.message));
  await page.addInitScript(() => {
    window.signals = [];
    window.buffers = 0;
    const play = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.buffers++;
      return play.apply(this,args);
    };
    Object.defineProperty(navigator,'mediaDevices',{value:{
      enumerateDevices: async () => [],
      getUserMedia: async () => {
        const bus = SMF.ensure().createMediaStreamDestination();
        signals.push(bus);
        if (window.delayMic) await new Promise(resolve => window.releaseMic = resolve);
        return bus.stream;
      }
    }});
  });
  try {
    await page.goto(new URL('?p=08',base).href);
    await page.waitForFunction(()=>window.SMF?.pieceInfo() && window.PitchMeter);
    await page.click('#loop');
    const bar = page.locator('#score .bar-head').nth(1);
    await bar.press('Enter');
    await bar.press('Enter');
    assert.deepEqual(await page.evaluate(()=>SMF.practiceNotes().map(n=>n.bar)),[1,1,1]);
    await page.click('#loop');
    await page.evaluate(()=>SMF.seekBeat(0));
    await page.click('#waitBtn');
    await page.evaluate(()=>SMF.currentNotes().forEach(()=>document.querySelector('#waitSkip').click()));
    assert.match(await page.innerText('#waitInfo'),/已尝试 0\/42.*跳过 42.*暂无结果/);
    await page.click('#waitExit');
    await page.evaluate(()=>SMF.seekBeat(0));
    await page.evaluate(async()=>{
      window.delayMic=true;
      const a=PitchMeter.start();
      PitchMeter.stop();
      releaseMic();
      await a;
      window.delayMic=false;
    });
    const tracksEnded = () => page.evaluate(()=>signals.every(s=>s.stream.getTracks().every(t=>t.readyState==='ended')));
    assert.ok(await tracksEnded());

    // Play a +3 semitone melody with one wrong note (properly articulated), then silence.
    await page.click('#micBtn');
    await page.waitForFunction(()=>PitchMeter.freeKey());
    await page.click('#tabGuide');
    await page.evaluate(async()=>{
      const ctx=SMF.ensure(), notes=SMF.currentNotes(), sec=60/SMF.bpm();
      const osc=ctx.createOscillator(), gain=ctx.createGain();
      gain.gain.value=.11;
      osc.connect(gain).connect(signals[signals.length-1]);
      document.querySelector('#play').click();
      const deadline=performance.now()+5000;
      while (!SMF.scoringTarget()) {
        if (performance.now()>deadline) throw new Error('No first note after countdown');
        await new Promise(requestAnimationFrame);
      }
      const start=ctx.currentTime;
      for (const n of notes.slice(0,9)) {
        const at=start+n.s*sec;
        osc.frequency.setValueAtTime(440*2**((n.p+3+(n.index===5?2:0)-69)/12),at);
        gain.gain.setValueAtTime(.11,at);
        gain.gain.setValueAtTime(0,at+n.d*sec-.062);
      }
      osc.start(start);
      osc.stop(start+notes[9].s*sec-.05);
    });
    await page.waitForTimeout(3600);
    await page.click('#pitchReportBtn');
    assert.deepEqual(errors,[]);
    await page.waitForSelector('#prDialog.open');
    const coverage=await page.innerText('#prCoverage');
    const intervals=await page.innerText('#prIntervals');
    assert.ok(coverage,await page.innerText('#prDialog'));
    assert.match(coverage,/自由起调（升 3 个半音）.*确认完成 9\/42.*音准命中 8\/42/);
    assert.match(intervals,/音程命中 6\/8/);
    assert.equal(await page.evaluate(()=>window.buffers),0,'unexpected melody or reference note');
    assert.ok(await tracksEnded());
    await page.click('#prAgain');
    await page.waitForFunction(()=>PitchMeter.freeKey() && SMF.isPlaying());
    await page.click('#pitchReportBtn');
    await page.waitForSelector('#prDialog.open');
    assert.match(await page.innerText('#prEmpty'),/还不能判断旋律/);
    await page.click('#prClose');
    await page.click('#pitchClose');

    // Wait for the singer instead of the score clock. Hold a repeated note.
    await page.evaluate(()=>SMF.seekBeat(0));
    await page.click('#waitBtn');
    await page.click('#micBtn');
    await page.waitForFunction(()=>PitchMeter.freeKey());
    await page.evaluate(()=>{
      const ctx=SMF.ensure(), gain=ctx.createGain();
      gain.gain.value=.12;
      window.tone=ctx.createOscillator();
      tone.connect(gain).connect(signals[signals.length-1]);
      window.sing = midi=>{tone.frequency.value=440*2**((midi-69)/12)};
      sing(62); tone.start();
    });
    const waitForIndex = index=>page.waitForFunction(i=>SMF.currentTargetNote()?.index===i,index,{timeout:3000});
    await waitForIndex(1);
    await page.evaluate(()=>sing(59));
    await waitForIndex(2);
    await page.evaluate(()=>sing(62));
    await waitForIndex(3);
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(()=>SMF.currentTargetNote().index),3);
    await page.evaluate(()=>tone.stop());
    await page.setViewportSize({width:844,height:390});
    await page.waitForTimeout(500);
    const layout=await page.evaluate(()=>({
      score:document.querySelector('#stage').getBoundingClientRect().height,
      dock:document.querySelector('#mDock').getBoundingClientRect().bottom
    }));
    assert.ok(layout.score>80 && layout.dock<=391, JSON.stringify(layout));
    await page.click('#pitchClose');
    assert.ok(await tracksEnded());
    assert.deepEqual(errors,[]);
    return {coverage, intervals, layout};
  } finally { await page.close(); }
}

module.exports = verify;
if (require.main===module) {
  (async()=>{
    const {chromium} = require('playwright');
    const browser = await chromium.launch({channel:'chrome',args:['--mute-audio']});
    try { console.log(await verify(browser,process.argv[2] || 'http://127.0.0.1:8000/')); }
    finally { await browser.close(); }
  })().catch(e=>{console.error(e);process.exitCode=1;});
}
