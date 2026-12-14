const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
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

test('脚本、字体、曲谱和离线缓存的发布版本一致',()=>{
  const html=read('index.html'), sw=read('sw.js'), player=read('player.js');
  const version=sw.match(/const VERSION = '([^']+)'/)[1];
  const pack=sw.match(/const SAMPLE_VERSION = '([^']+)'/)[1];
  assert.ok(html.includes("window.SMF_VERSION = '"+version+"'"));
  for (const name of ['player.js','audio.js','keyboard.js','intonation.js','ranking.js','pitch.js','quiz.js','bravura-subset.otf']) {
    assert.ok(html.includes(name+'?v='+version),name);
    assert.ok(sw.includes("'"+name+"'"),name);
  }
  assert.ok(html.includes('sw.js?v='+version));
  assert.ok(player.includes(pack));
  assert.ok(read('deploy/check.sh').includes('ranking.js?v='+version));
  for (const file of ['pieces','notes','keys']) assert.ok(sw.includes('data/'+file+'.json'));
});
