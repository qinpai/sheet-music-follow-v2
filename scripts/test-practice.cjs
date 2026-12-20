const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const Sight = require('../scoring.js');
const Melody = require('../intonation.js');
const read = path => readFileSync(require.resolve('../'+path),'utf8');

function melody(offsets, mode = 'relative') {
  const m = new Melody(mode);
  offsets.forEach((diff,index)=>{
    if (diff===null) return;
    for (const delta of [0,2,-2,0,1,-1,0]) m.record({index,bar:0},diff+delta,false);
  });
  return m.result();
}

test('任意起调保留原旋律，含非整半音、整八度和超过八度的移调',()=>{
  for (const shift of [-1600,-1200,-525,0,300,637,1240]) {
    const result=melody(Array(8).fill(shift));
    assert.equal(result.offset,shift);
    assert.ok(result.notes.every(n=>n.ok) && result.intervals.every(i=>i.ok));
  }
});

test('首音偏离时另外两音决定调高，错误仍保留在结果内',()=>{
  const result=melody([500,300,300,300]);
  assert.equal(result.offset,300);
  assert.equal(result.notes[0].cents,200);
  assert.equal(result.notes[0].ok,false);
});

test('中途换调、渐渐走低和跳错八度不能被逐音校正',()=>{
  const result=melody([300,300,300,100,100,100,100,100]);
  assert.equal(result.offset,300);
  assert.equal(result.notes.filter(n=>n.ok).length,3);
  assert.equal(result.intervals.filter(i=>!i.ok).length,1);
  assert.equal(melody([0,0,0,-30,-60,-90]).notes[5].ok,false);
  assert.equal(melody([0,0,0,1200]).notes[3].ok,false);
});

test('少于两个音无法评价旋律，断点不跨接，双音短句保留第二音的误差',()=>{
  assert.equal(melody([]),null);
  assert.equal(melody([300]),null);
  assert.equal(melody([300,null,300]).intervals.length,0);
  assert.equal(melody([300,400]).notes[1].cents,100);
  assert.equal(melody([300,400]).intervals[0].ok,false);
});

test('固定音高支持纯八度等价或严格音区，超差帧没有被丢弃',()=>{
  assert.equal(melody([-1200],'octave').notes[0].ok,true);
  assert.equal(melody([-1200],'strict').notes[0].ok,false);
  assert.equal(melody([300],'octave').notes[0].ok,false);
  const m=new Melody('strict');
  for (const sample of [0,0,400,400,400]) m.record({index:0},sample,false);
  assert.equal(m.result().notes[0].cents,400);
});

test('跟弹首音要求连续稳定，重启一轮后重定调',()=>{
  const m=new Melody();
  for (const time of [0,20,40,200,220,240,260]) m.anchorWait(0,-350,time);
  assert.equal(m.offset,null);
  for (const time of [270,300,340,370]) m.anchorWait(0,-250,time);
  assert.equal(m.offset,-250);
  assert.equal(m.error(-250),0);
  assert.equal(m.error(-100),150);
  assert.equal(new Melody().offset,null);
});

test('三帧有效音即参与实时定调，稀疏和混合帧数与报告一致',()=>{
  for(const counts of [[3,3,3],[4,4,4],[5,5,5],[2,5,4,3]]) {
    const m=new Melody();
    counts.forEach((frames,index)=>{
      for(let i=0;i<frames;i++) m.record({index},frames===2 ? 600 : 300);
    });
    assert.equal(m.offset,300);
    assert.equal(m.result().offset,m.offset);
    assert.equal(m.result().notes.length,3);
  }
});

test('逐音首答排除瞬间滑音和中断，纠正后保留第一次稳定偏差',()=>{
  const m=new Melody('strict');
  const sing=(index,diff,t)=>m.waitAttempt({index},diff,t);
  assert.equal(sing(0,500,0),null);
  assert.equal(sing(0,500,25),null);
  assert.equal(sing(0,500,150),null);
  for (const t of [175,200,225]) assert.equal(sing(0,0,t),null);
  assert.equal(sing(0,0,275),'hit');
  for (const t of [300,340,380]) assert.equal(sing(1,500,t),null);
  assert.equal(sing(1,500,420),'miss');
  assert.equal(sing(1,500,450),null);
  for (const t of [480,520,560]) assert.equal(sing(1,0,t),null);
  assert.equal(sing(1,0,600),'hit');
  assert.deepEqual(m.result().notes.map(n=>n.cents),[0,500]);
});

test('曲库的音高、时值、曲号、小节以及音符数一致',()=>{
  const pieces=JSON.parse(read('data/pieces.json')).pieces;
  const notes=JSON.parse(read('data/notes.json'));
  assert.equal(new Set(pieces.map(p=>p.id)).size,pieces.length);
  for (const p of pieces) {
    const rows=notes[p.id];
    assert.equal(+p.no,p.id);
    assert.equal(rows.length,p.noteCount);
    let end=0;
    for (const n of rows) {
      assert.ok(n.s>=end && n.d>0 && Number.isInteger(n.p) && n.p>=0 && n.p<=127);
      assert.equal(n.bar,Math.floor(n.s/p.bpb));
      end=n.s+n.d;
    }
    assert.ok(end<=p.beats);
  }
});

test('第 32 首第 13 小节的六个音和《箫》结尾的延音、休止',()=>{
  const notes=JSON.parse(read('data/notes.json'));
  const bar=notes[32].filter(n=>n.bar===12);
  assert.deepEqual(bar.map(n=>n.p),[67,69,67,64,67,64]);
  assert.deepEqual(bar.map(n=>n.s),[24,24.5,24.75,25,25.5,25.75]);
  assert.deepEqual(bar.map(n=>n.d),[.5,.25,.25,.5,.25,.25]);
  assert.deepEqual(notes[3].filter(n=>n.s>=52),[{p:67,s:52,d:3,bar:26}]);
  const piece=JSON.parse(read('data/pieces.json')).pieces.find(p=>p.id===3);
  assert.equal(piece.beats-notes[3].at(-1).s-notes[3].at(-1).d,1);
  assert.equal(piece.noteCount,65);
});

test('10 曲 693 次起音按原时值和选定速度独唱，评分上下界及请求大小',()=>{
  const pieces=JSON.parse(read('data/pieces.json')).pieces;
  const rows=JSON.parse(read('data/notes.json'));
  let total=0;
  for(const p of pieces){
    const notes=rows[p.id], cents=notes.map(()=>0);
    total+=notes.length;
    const timing=notes.map(n=>[1000*n.s,1000*n.d]);
    assert.equal(Sight.grade(cents,timing,notes).score,100);
    assert.ok(Sight.validTiming(timing,cents,notes));
    const body={piece:p.no,name:'歌'.repeat(12),consent:true,ticket:'f'.repeat(64),
      scheme:Sight.version,extra:0,cents:cents.map(()=>-9600),timing};
    assert.ok(Buffer.byteLength(JSON.stringify(body))<4096);
    for(const bpm of [p.bpm,Math.round(p.bpm*.75)]){
      const track=new Sight.Rhythm();
      for(let t=0;t<p.beats;t+=bpm/3600){
        const n=notes.find(n=>t>=n.s&&t<n.s+n.d-.055*bpm/60);
        track.sample(t,n?n.p-4:null,n ? .08:0,bpm);
      }
      const actual=track.measure(notes,cents);
      assert.ok(Sight.validTiming(actual,cents,notes));
      const result=Sight.grade(cents,actual,notes);
      assert.equal(result.hits,notes.length,p.no);
      assert.ok(result.score>=98 && result.score<=100);
    }
  }
  assert.equal(total,693);
});

test('音分宽容曲线、节奏比例、漏唱、拖长重复音和调高漂移分别影响分项',()=>{
  for(const [e,y] of [[0,1],[35,1],[50,.9],[75,.6],[100,.2],[120,0]])
    assert.ok(Math.abs(Sight.credit(-e)-y)<1e-6);
  const scope=[0,1,2,3].map(s=>({s,d:1,p:60})),cents=[0,0,0,0];
  const times=scope.map(n=>[n.s*1000,900]);
  const clean=Sight.grade(cents,times,scope);
  assert.deepEqual([clean.melody,clean.rhythm,clean.completeness],[70,20,10]);
  assert.equal(Sight.grade(cents,null,scope).score,100);
  const late=Sight.grade(cents,[[0,900],[1300,300],[2000,900],[3000,900]],scope);
  assert.ok(late.rhythm<clean.rhythm && late.issues.some(i=>i.reason==='起音偏晚'));
  assert.equal(late.melody,70);
  assert.equal(Sight.grade([0,0,0,150],times,scope).tuning,0);
  const short=Sight.grade([0,0,null,null],[...times.slice(0,2),null,null],scope);
  assert.ok(short.score<=50 && !short.reachedEnd);
  const r=new Sight.Rhythm();
  for(let i=0;i<240;i++)r.sample(i/60,60,.1,60);
  const held=Sight.grade(cents,r.measure(scope,cents),scope);
  assert.equal(held.hits,1);
  assert.ok(held.issues.some(x=>x.reason.includes('未确认第二次起音')));
  const rest=[{s:0,d:1,p:60},{s:2,d:1,p:62}];
  assert.ok(Sight.grade([0,0],[[0,1950],[2000,850]],rest).issues.some(x=>x.reason.includes('休止')));
});

test('模拟考试支持少量漏唱的速度估计，同时不把拖长同音凭空分开',()=>{
  const notes=Array.from({length:8},(_,s)=>({s,d:1,p:60+s}));
  for(const scale of [.92,1.08]){
    const track=new Sight.Rhythm();
    for(let i=0;i<560;i++){
      const t=i/60;
      track.sample(t*scale+.04,t%1<.85 && t<8?60+Math.floor(t):null,t%1<.85 && t<8 ? .09:0,60);
    }
    const fitted=track.align(notes);
    assert.ok(fitted && Math.abs(fitted.scale-scale)<.015);
    assert.equal(Sight.grade(notes.map(()=>0),fitted.measure(notes,notes.map(()=>0)),notes).score,100);
    assert.equal(track.align(notes.slice(1)),null);
  }
});

test('V3.6 验收：10 曲统一移调不扣分、首尾错音分差 ≤3、中途换调扣分且不折中',()=>{
  const pieces=JSON.parse(read('data/pieces.json')).pieces;
  const rows=JSON.parse(read('data/notes.json'));
  assert.equal(Sight.version,'sight-36');
  for(const p of pieces){
    const s=rows[p.id], t=s.map(n=>[n.s*1000,n.d*1000]);
    const evalRaw=edit=>{
      const raw=s.map(()=>0);
      edit(raw);
      const res=Melody.fromMatched(raw.map((rawDiff,index)=>({index,bar:s[index].bar,rawDiff})),'relative');
      const cents=s.map((_,i)=>res.notes.find(n=>n.index===i)?.cents??null);
      return {res,grade:Sight.grade(cents,t,s)};
    };
    assert.equal(evalRaw(r=>r.fill(350)).grade.score,100,p.no);
    const first=evalRaw(r=>{r[0]=r[1]=200;}).grade;
    const mid=evalRaw(r=>{r[15]=r[16]=200;}).grade;
    assert.ok(Math.abs(first.score-mid.score)<=3,p.no+': '+first.score+' vs '+mid.score);
    assert.equal(first.display.melody+first.display.rhythm+first.display.completeness,first.score);
  }
  const s8=rows[8], t8=s8.map(n=>[n.s*1000,n.d*1000]);
  const split=Melody.fromMatched(s8.map((n,index)=>({index,bar:n.bar,rawDiff:index<21?0:200})),'relative');
  assert.equal(split.offset,0);
  assert.equal(split.keyChanged,true);
  const gSplit=Sight.grade(s8.map((_,i)=>split.notes.find(n=>n.index===i).cents),t8,s8);
  assert.ok(gSplit.score<80 && gSplit.quality.K===0);
});

test('V3.6 验收：《乃呦乃》42 位置漏唱在 95%–105% 速度下分差 ≤5 且末音不被截断',()=>{
  const pieces=JSON.parse(read('data/pieces.json')).pieces;
  const rows=JSON.parse(read('data/notes.json'));
  const p8=pieces.find(p=>p.id===8), s=rows[8].map((n,index)=>({...n,index})), bps=p8.bpm/60;
  const tail=Math.max(1.5,p8.beats*.08);
  function sim(scale,skip){
    const r=new Sight.Rhythm();
    for(let j=0;j/60*bps<p8.beats+tail;j++){
      const t=j/60*bps, u=t/scale;
      const v=s.find(n=>n.index!==skip && u>=n.s && u<n.s+n.d*.82);
      r.sample(t,v?v.p+3:null,v?.p?.08:0,p8.bpm);
    }
    const m=r.match(s,{allowTempoFit:true});
    const mel=Melody.fromMatched(m.rawDiffs.map((rawDiff,index)=>rawDiff==null?null:{index,bar:s[index].bar,rawDiff}),'relative');
    const cents=s.map((_,i)=>mel.notes.find(n=>n.index===i)?.cents??null);
    const g=Sight.grade(cents,m.timing,s,{extraAttacks:m.extraAttacks,strictTempo:true,uncertainRepeats:m.uncertainRepeats});
    assert.equal(g.display.melody+g.display.rhythm+g.display.completeness,g.score);
    return g;
  }
  const base=s.map((_,i)=>sim(1,i).score);
  for(const sc of [.95,.98,1.02,1.05]){
    const full=sim(sc,-1);
    assert.equal(full.reachedEnd,true,'scale '+sc);
    assert.equal(full.score,100,'scale '+sc);
    for(let i=0;i<s.length;i++){
      assert.ok(Math.abs(sim(sc,i).score-base[i])<=5,`scale=${sc} skip=${i}`);
    }
  }
});

test('V3.6 验收：同音连唱上限、短唱/抢拍/多唱/掉帧与上屏分项之和一致',()=>{
  const rows=JSON.parse(read('data/notes.json'));
  const s=rows[8], c=s.map(()=>0), t=s.map(n=>[n.s*1000,n.d*1000]);
  assert.equal(Sight.grade(c.map((v,i)=>i===15?null:v),t.map((v,i)=>i===15?null:v),s).score,98);
  const merge=lim=>{
    const tm=t.map(x=>x.slice()); let k=0,j=0;
    for(let i=1;i<s.length;i++){
      if(s[i].p===s[i-1].p && s[i].s===s[i-1].s+s[i-1].d && j<lim){tm[k][1]+=tm[i][1];tm[i]=null;j++;}
      else k=i;
    }
    return Sight.grade(c,tm,s);
  };
  const m8=merge(8), m11=merge(11);
  assert.ok(m8.score<=81 && m8.confirmed===34);
  assert.ok(m11.score<=74 && m11.confirmed===31 && m11.confirmed*5<s.length*4);
  const shortAll=Sight.grade(c,t.map(([a,d])=>[a,Math.round(d*.45)]),s);
  assert.ok(shortAll.score<95);
  const extra=Sight.grade(c,t,s,{extraAttacks:4});
  assert.equal(extra.score,98);
  // Dropped frames flagged as capture failure
  const drop=new Sight.Rhythm();
  for(let j=0;j<600;j++){
    const b=j/60*1.8;
    if(b>4 && b<6) continue;
    drop.sample(b,67,.08,108);
  }
  assert.equal(drop.captureQuality(s).ok,false);
});

test('脚本、字体、曲谱和离线缓存的发布版本一致',()=>{
  const html=read('index.html'), sw=read('sw.js'), player=read('player.js');
  const version=sw.match(/const VERSION = '([^']+)'/)[1];
  const pack=sw.match(/const SAMPLE_VERSION = '([^']+)'/)[1];
  assert.ok(html.includes("window.SMF_VERSION = '"+version+"'"));
  for (const name of ['player.js','audio.js','keyboard.js','intonation.js','scoring.js','ranking.js','pitch.js','quiz.js','bravura-subset.otf']) {
    assert.ok(html.includes(name+'?v='+version),name);
    assert.ok(sw.includes("'"+name+"'"),name);
  }
  assert.ok(html.includes('sw.js?v='+version));
  assert.ok(player.includes(pack));
  assert.ok(read('deploy/check.sh').includes('ranking.js?v='+version));
  for (const file of ['pieces','notes','keys']) assert.ok(sw.includes('data/'+file+'.json'));
});
