// Local, disposable service. No physical microphone or public submissions.
const {makeServer}=require('../server/ranking.cjs');
const {chromium}=require('playwright');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const path=require('node:path');
const dir=process.env.SMF_EVIDENCE;
const snap=(page,file)=>dir ? page.screenshot({path:path.join(dir,file+'.png')}) : Promise.resolve();
async function test(){
  const server=makeServer({preview:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    browser=await chromium.launch({channel:'chrome',args:['--mute-audio']});
    const page=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844}});
    page.setDefaultTimeout(6500);
    const errors=[], calls=[], sent=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',r=>{
      if(r.url().includes('/api/rank/'))calls.push(r.url().split('/').pop());
      if(r.url().endsWith('/api/rank/submit'))sent.push(r.postDataJSON());
    });
    await page.addInitScript(()=>{
      window.rates=[];
      const original=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        rates.push(this.playbackRate.value);
        return original.apply(this,args);
      };
      Object.defineProperty(navigator,'mediaDevices',{value:{
        enumerateDevices:async()=>[],
        getUserMedia:async()=>{
          window.bus=SMF.ensure().createMediaStreamDestination();
          return bus.stream;
        }
      }});
      window.sing=async shift=>{
        const ctx=SMF.ensure(), notes=SMF.currentNotes(), sec=60/SMF.bpm();
        const osc=ctx.createOscillator(), gain=ctx.createGain();
        gain.gain.value=.11;
        osc.connect(gain).connect(bus);
        const end=performance.now()+6000;
        while(!SMF.scoringTarget()){
          if(performance.now()>end) throw Error('Missing target');
          await new Promise(requestAnimationFrame);
        }
        const t=ctx.currentTime;
        for(const n of notes){
          const at=t+sec*n.s;
          osc.frequency.setValueAtTime(440*2**((n.p+shift-69)/12),at);
          gain.gain.setValueAtTime(.11,at);
          gain.gain.setValueAtTime(0,at+sec*n.d-.062);
        }
        osc.start(t);osc.stop(t+sec*26);
      };
    });
    await page.goto('http://127.0.0.1:'+server.address().port+'/?p=08');
    await page.waitForFunction(()=>window.SMF?.pieceInfo());
    // Main screen leaderboard entry works directly on mobile and contains no start-challenge button.
    assert.ok(await page.isVisible('#mRankBtn'));
    await page.tap('#mRankBtn');
    await page.waitForSelector('#rankDialog.open');
    assert.equal(await page.locator('#rankStart').count(),0);
    await page.waitForFunction(()=>document.querySelector('#rankStatus').textContent.includes('还没有成绩'));
    await snap(page,'board-empty');
    await page.tap('#rankClose');
    // Open unified mock/practice bar -> switch to accompanied practice tab.
    await page.tap('#mMicBtn');
    await page.waitForFunction(()=>PitchMeter.freeKey());
    assert.equal(await page.getAttribute('#pitchBar','data-panel'),'mock');
    await page.tap('#tabGuide');
    assert.equal(await page.getAttribute('#pitchBar','data-panel'),'practice');
    await page.tap('#pitchGuide');
    await page.waitForTimeout(300);
    await snap(page,'guide');
    await page.tap('#mPlay');
    await page.evaluate(()=>sing(3));
    await page.waitForFunction(()=>rates.length>=3);
    const rates=await page.evaluate(()=>window.rates);
    assert.ok(rates.every(v=>Math.abs(12*Math.log2(v)-3)<.12),JSON.stringify(rates));
    await page.tap('#pitchGuide');
    await page.waitForTimeout(200);
    const off=await page.evaluate(()=>rates.length);
    await page.waitForTimeout(850);
    assert.equal(await page.evaluate(()=>rates.length),off);
    await page.tap('#pitchReportBtn');
    await page.waitForSelector('#prDialog.open');
    assert.ok(await page.isHidden('#rankForm'));
    assert.equal(calls.filter(x=>x!=='board?piece=08').length,0);
    await page.tap('#prClose');
    // Switch to independent mock tab and run 1x full-speed mock (silent ticket + post-test optional submit).
    await page.tap('#tabMock');
    await page.selectOption('#mockSpeed','1');
    await page.tap('#mockStart');
    await page.waitForFunction(()=>PitchMeter.ranking());
    assert.ok(await page.isDisabled('#pitchGuide'));
    assert.ok(await page.isHidden('#pitchNeedle'));
    await page.evaluate(()=>sing(-4));
    await page.waitForSelector('#rankForm:visible',{timeout:21500});
    const score=Number(await page.innerText('#prScore'));
    const parts=await page.locator('#prBreakdown .part strong').allInnerTexts();
    const partSum=parts.reduce((acc,s)=>acc+Number(s.split('/')[0].trim()),0);
    assert.equal(partSum,score,'displayed sub-scores must sum to total: '+JSON.stringify(parts));
    assert.match(await page.innerText('#prUnverified'),/唱名未核验/);
    console.log(await page.innerText('#prBreakdown'),await page.innerText('#prDetail'));
    assert.ok(score>=90&&score<=100,'expected clean relative singing: '+score);
    assert.ok(await page.isDisabled('#rankSend'));
    await page.fill('#rankName','试唱者');
    assert.ok(await page.isDisabled('#rankSend'));
    assert.ok(!calls.includes('submit'));
    await page.locator('#rankName').blur();
    await snap(page,'rank-report');
    await page.check('#rankConsent');
    assert.ok(!calls.includes('submit'));
    await page.tap('#prClose');
    await page.tap('#pitchReportBtn');
    await page.waitForSelector('#rankForm:visible');
    assert.match(await page.innerText('#prCoverage'),/模考（原速）/);
    assert.equal(await page.isChecked('#rankConsent'),false);
    assert.ok(await page.isDisabled('#rankSend'));
    await page.check('#rankConsent');
    await page.tap('#rankSend');
    await page.waitForFunction(()=>document.querySelector('#rankResult').textContent.includes('已上榜'));
    assert.equal(calls.filter(x=>x==='submit').length,1);
    assert.deepEqual(Object.keys(sent[0]).sort(),['cents','consent','extra','name','piece','scheme','ticket','timing']);
    assert.equal(sent[0].scheme,'sight-36');
    await page.tap('#prRank');
    await page.waitForSelector('#rankList li.mine');
    assert.equal(await page.innerText('#rankList strong'),score+' 分');
    await snap(page,'rank-board');
    page.once('dialog',d=>d.accept());
    await page.tap('#rankRemove');
    await page.waitForFunction(()=>document.querySelector('#rankStatus').textContent.includes('还没有成绩'));
    await page.tap('#rankClose');
    await page.waitForSelector('#prDialog.open');
    assert.match(await page.innerText('#rankEligibility'),/已撤回/);
    assert.equal(await page.innerText('#rankResult'),'');
    await page.tap('#prClose');
    await page.tap('#pitchReportBtn');
    assert.match(await page.innerText('#rankEligibility'),/已撤回/);
    assert.ok(await page.isHidden('#rankForm'));
    await page.tap('#prClose');
    // Landscape pause & early report cancel mock exam cleanly.
    await page.setViewportSize({width:568,height:320});
    await page.tap('#tabMock');
    await page.tap('#mockStart');
    await page.waitForFunction(()=>PitchMeter.ranking());
    await page.waitForSelector('#pitchHint:visible');
    assert.match(await page.innerText('#pitchHint'),/模考中/);
    page.once('dialog',d=>d.dismiss());
    await page.tap('#pitchReportBtn');
    assert.ok(await page.evaluate(()=>PitchMeter.ranking()));
    await page.tap('#mPlay');
    assert.ok(!await page.evaluate(()=>PitchMeter.ranking()));
    await page.waitForSelector('#pitchHint:visible');
    assert.match(await page.innerText('#pitchHint'),/已退出模考/);
    await snap(page,'rank-paused');
    await page.tap('#tabMock');
    await page.tap('#mockStart');
    await page.waitForFunction(()=>PitchMeter.ranking());
    page.once('dialog',d=>d.accept());
    await page.tap('#pitchReportBtn');
    await page.waitForSelector('#prDialog.open');
    assert.equal(await page.evaluate(()=>PitchMeter.ranking() || PitchMeter.isActive()),false);
    assert.ok(await page.isHidden('#rankForm'));
    assert.equal(calls.filter(x=>x==='submit').length,1);
    await page.tap('#prClose');
    // Non-1x mock exam makes ZERO ranking API calls and does not show rankForm.
    await page.setViewportSize({width:390,height:844});
    await page.selectOption('#mockSpeed','1.1');
    const traffic=calls.length;
    await page.tap('#mockStart');
    await page.waitForFunction(()=>PitchMeter.assessing()&&!PitchMeter.ranking());
    await page.evaluate(()=>sing(3));
    await page.waitForSelector('#prDialog.open',{timeout:21500});
    assert.match(await page.innerText('#prCoverage'),/模考（110%）/);
    assert.ok(Number(await page.innerText('#prScore'))>=90);
    assert.ok(await page.isHidden('#rankForm'));
    await page.locator('#prCheck input').first().check();
    await snap(page,'mock-report');
    await page.tap('#prClose');
    await page.tap('#pitchReportBtn');
    assert.match(await page.innerText('#prCoverage'),/模考（110%）/);
    assert.equal(calls.length,traffic);
    assert.deepEqual(errors,[]);
    console.log({rates,score,calls,errors});
  } finally {await browser?.close();server.close();server.closeAllConnections();}
}
test().catch(err=>{console.error(err);process.exitCode=1;});
