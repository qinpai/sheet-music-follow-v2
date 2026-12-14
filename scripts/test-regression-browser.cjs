// Isolated UI regression tests. Synthetic audio only, no hardware or live site.
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {chromium}=require('playwright');
const {makeServer}=require('../server/ranking.cjs');

function setupAudio() {
  window.calls=0;
  Object.defineProperty(navigator,'mediaDevices',{value:{
    enumerateDevices:async()=>['内置麦克风','USB 外接麦克风'].map((label,i)=>({
      kind:'audioinput',deviceId:String(i+1),label
    })),
    getUserMedia:async()=>{
      calls++;
      const ctx=SMF.ensure(), bus=ctx.createMediaStreamDestination();
      window.tone=midi=>{
        window.osc?.stop();
        if (!midi) return;
        window.osc=ctx.createOscillator();
        osc.frequency.value=440*2**((midi-69)/12);
        const gain=ctx.createGain();
        gain.gain.value=.12;
        osc.connect(gain).connect(bus);
        osc.start();
      };
      return bus.stream;
    }
  }});
}

async function main(){
  const server=makeServer({preview:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/?p=08';
  const errors=[];
  let browser;
  async function page(mobile=false) {
    const p=await browser.newPage({serviceWorkers:'block',hasTouch:mobile,isMobile:mobile,
      viewport:mobile?{width:568,height:320}:{width:1366,height:820}});
    p.setDefaultTimeout(7000);
    p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    await p.addInitScript(setupAudio);
    return p;
  }
  const ready=p=>p.waitForFunction(()=>window.SMF?.pieceInfo()&&!document.body.classList.contains('booting'));
  async function delay(p,script){
    let release;
    const gate=new Promise(resolve=>release=resolve);
    await p.route('**/'+script+'*',async r=>{await gate;await r.continue();});
    await p.goto(url,{waitUntil:'commit'});
    await ready(p);
    return async()=>{release();await p.waitForLoadState('load');};
  }
  try {
    browser=await chromium.launch({channel:'chrome',args:['--mute-audio']});
    const p=await page(true);
    await p.route('**/ranking.js*',r=>r.abort());
    const release=await delay(p,'pitch.js');
    assert.ok(await p.isDisabled('#mMicBtn'));
    assert.ok(await p.isDisabled('#micBtn'));
    await release();
    assert.equal(await p.evaluate(()=>calls),0);
    await p.tap('#mMoreBtn');
    await p.selectOption('#layoutChoice','desktop');
    await p.reload();await ready(p);
    await p.tap('#restoreAuto');
    assert.equal(await p.evaluate(()=>localStorage.getItem('smf2.layout')),'auto');
    await p.reload();await ready(p);
    assert.ok(await p.isVisible('#mMicBtn'));
    await p.setViewportSize({width:980,height:450});
    assert.ok(await p.evaluate(()=>{
      document.body.classList.remove('ui-mobile');
      window.dispatchEvent(new Event('pageshow'));
      return document.body.classList.contains('ui-mobile');
    }), 'restore the phone layout before the first frame on pageshow');
    await p.setViewportSize({width:568,height:320});
    await p.tap('#mMicBtn');
    await p.waitForFunction(()=>PitchMeter.isActive());
    await p.tap('#mMoreBtn');await p.tap('#waitBtn');
    await p.evaluate(()=>tone(67));
    await p.waitForFunction(()=>SMF.scoringTarget()?.index===1);
    await p.evaluate(()=>tone(69));
    await p.waitForFunction(()=>document.querySelector('#waitFb').textContent.includes('首次偏音'));
    await p.evaluate(()=>tone(64));
    await p.waitForFunction(()=>SMF.scoringTarget()?.index===2);
    await p.evaluate(()=>{
      tone(null);
      for(let i=2;i<42;i++) document.querySelector('#waitSkip').click();
    });
    await p.waitForSelector('#prDialog.open');
    assert.match(await p.innerText('#waitInfo'),/跳过 40.*首答正确 1\/2.*完成 2\/42/);
    assert.match(await p.innerText('#prHitSub'),/1\/2/);
    assert.match(await p.innerText('#prLevel'),/音准专项/);
    assert.match(await p.innerText('#rankEligibility'),/本地评分/);
    assert.ok(await p.isHidden('#prRank'));
    console.log('PASS: delayed microphone, layout recovery, corrected note, missing ranking script');
    await p.close();

    const exam=await page(true);
    const requests=[];
    exam.on('request',r=>{if(r.url().includes('api/rank/'))requests.push(r.url());});
    await exam.goto(url);await ready(exam);
    // Settings menu no longer has redundant mock or leaderboard controls.
    assert.equal(await exam.locator('#moreMenu #mockStart, #moreMenu #rankOpen').count(),0);
    assert.ok(await exam.isVisible('#mRankBtn'));
    await exam.tap('#mMicBtn');
    await exam.waitForFunction(()=>PitchMeter.isActive());
    await exam.selectOption('#mockSpeed','.75');
    await exam.tap('#mockStart');
    await exam.waitForFunction(()=>PitchMeter.assessing());
    assert.equal(await exam.evaluate(()=>SMF.bpm()),81);
    assert.ok(!await exam.evaluate(()=>PitchMeter.ranking() || PitchMeter.guideEnabled()));
    for(const id of ['#pitchNeedle','#pitchGuide','#pitchSung','#score .lyr'])
      assert.ok(await exam.locator(id).first().isHidden(),id);
    assert.ok(await exam.isVisible('#pitchHint'));
    await exam.tap('#mPlay');
    assert.match(await exam.innerText('#pitchHint'),/退出模考/);
    await exam.tap('#tabGuide');
    assert.ok(await exam.isVisible('#pitchGuide'));
    assert.deepEqual(requests,[]);
    await exam.close();
    console.log('PASS: local mock at 75%, no hints, no API calls, pause exits, unified UI');

    const m=await page(true);
    await m.goto(url);await ready(m);
    await m.tap('#mMicBtn');await m.waitForFunction(()=>PitchMeter.isActive());
    await m.tap('#tabGuide');
    await m.selectOption('#pitchMode','octave');
    await m.tap('#mPianoBtn');await m.tap('#mMoreBtn');await m.tap('#waitBtn');
    for(const [width,height] of [[568,270],[568,320],[390,355]]){
      await m.setViewportSize({width,height});
      await m.waitForFunction(()=>document.getElementById('mDock').getBoundingClientRect().bottom<=innerHeight+1);
      await m.waitForTimeout(300);
      const missed=await m.evaluate(()=>{
        const selectors=['#mPlay','#mMoreBtn','#pitchRefBtn','#pitchReportBtn','#waitSkip','#pitchDev'];
        const bad=selectors.filter(sel=>{
          const el=document.querySelector(sel),r=el.getBoundingClientRect();
          return !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
        const head=document.querySelector('#score .nh.on').getBoundingClientRect();
        const wrap=document.querySelector('#wrap').getBoundingClientRect();
        if(head.top<wrap.top-1 || head.bottom>wrap.bottom+1)bad.push('active note');
        return bad;
      });
      assert.deepEqual(missed,[],width+'x'+height+': '+missed);
    }
    console.log('PASS: short landscape controls and active note');
    await m.close();

    for (const slow of [false,true]){
      const k=await page();
      if (slow) {
        const resume=await delay(k,'keyboard.js');
        await resume();
      } else {await k.goto(url);await ready(k);}
      await k.focus('#kb [data-midi="60"]');await k.keyboard.press('ArrowRight');
      assert.equal(await k.evaluate(()=>document.activeElement.dataset.midi),'61');
      assert.equal(await k.getAttribute('#progRail','aria-valuenow'),'0.00');
      await k.selectOption('#mode','key');await k.selectOption('#key','2');
      await k.reload();await ready(k);
      assert.equal(await k.inputValue('#key'),'2');
      assert.equal(await k.evaluate(()=>SMF.doPc()),2);
      await k.click('#moreBtn');await k.click('#syncbtn');
      await k.focus('#sync');await k.keyboard.press('ArrowRight');
      assert.match(await k.innerText('#syncbtn'),/5 ms/);
      await k.click('#synczero');
      assert.equal(await k.innerText('#syncbtn'),'音画校准');
      assert.equal(await k.inputValue('#sync'),'0');
      await k.close();
    }
    console.log('PASS: keyboard load orders, key persistence, sync reset');
    const q=await page();
    await q.goto(url);await ready(q);
    assert.ok(await q.isVisible('#rankOpen'));
    await q.click('#micBtn');await q.waitForFunction(()=>PitchMeter.freeKey());
    await q.click('#tabGuide');
    await q.click('#pitchGuide');
    await q.evaluate(()=>{
      if(document.querySelector('#countIn').getAttribute('aria-pressed')==='true')document.querySelector('#countIn').click();
      SMF.loopBar(0);
      window.shifts=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        shifts.push(12*Math.log2(this.playbackRate.value));
        return start.apply(this,args);
      };
    });
    await q.click('#play');await q.waitForFunction(()=>SMF.scoringTarget());
    await q.evaluate(()=>{
      const t=SMF.ensure().currentTime, beat=60/SMF.bpm();
      tone(70);
      osc.frequency.setValueAtTime(440*2**(-2/12),t+.5*beat);
      osc.frequency.setValueAtTime(440*2**(1/12),t+beat);
      osc.stop(t+1.8*beat);
    });
    await q.waitForFunction(()=>Math.abs(PitchMeter.guideShift()-3)<.15);
    await q.waitForFunction(()=>PitchMeter.guideShift()===null);
    assert.deepEqual(await q.evaluate(()=>shifts),[]);
    console.log('PASS: no stale guide on loop boundary');
    assert.deepEqual(errors,[]);
  }finally{
    await browser?.close();
    server.close();server.closeAllConnections();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
