'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {makeServer}=require('../server/ranking.cjs');
const Sight=require('../scoring.js');
const scheme=Sight.version;
const rows=require('../data/notes.json');
const timingFor=id=>rows[id].map(n=>[n.s*1000,n.d*1000]);
const complete=Array(42).fill(0),timing=timingFor(8);

async function setup(t) {
  let now=1700000000000;
  const server=makeServer({preview:true,clock:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const origin='http://127.0.0.1:'+server.address().port;
  const advance=ms=>{now+=ms;};
  function client(){
    let cookie='';
    async function request(route,body,status=200,headers={}) {
      const res=await fetch(origin+'/api/rank/'+route,{
        method:body?'POST':'GET',headers:{cookie,origin,'X-Practice':'1','Content-Type':'application/json',...headers},
        body:body?JSON.stringify(body):undefined});
      const data=await res.json();
      assert.equal(res.status,status,route+' '+JSON.stringify(data));
      assert.equal(res.headers.get('cache-control'),'no-store');
      if(res.headers.has('set-cookie')){
        assert.match(res.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
        cookie=res.headers.get('set-cookie').split(';')[0];
      }
      return data;
    }
    async function start(name='小音符'){
      const {ticket}=await request('start',{piece:'08',scheme});
      return {piece:'08',ticket,name,consent:true,cents:complete,scheme,timing,extra:0};
    }
    return {request,start,board:()=>request('board?piece=08')};
  }
  return {client,advance};
}
test('服务端校验同意、来源、昵称、数组长度、请求体上限和计分字段',async t=>{
  const {client,advance}=await setup(t), c=client();
  const body=await c.start();
  advance(16000);
  await c.request('submit',{...body,consent:false},400);
  await c.request('submit',{...body,score:100},400);
  await c.request('submit',{...body,cents:[0]},400);
  await c.request('submit',{...body,name:'   '},400);
  await c.request('submit',body,403,{origin:'https://example.org'});
  await c.request('submit',{...body,name:'a'.repeat(4200)},413);
  assert.equal((await c.board()).count,0);
});
test('同一挑战只生效一次，凭证绑定浏览器、曲目、时长和有效期',async t=>{
  const {client,advance}=await setup(t), c=client(), other=client();
  const body=await c.start();
  await other.start('测试者');
  await other.request('submit',body,409);
  await c.request('submit',body,409);
  advance(16000);
  await c.request('submit',{...body,piece:'19',cents:Array(22).fill(0)},409);
  const result=await c.request('submit',body);
  assert.deepEqual(result,{updated:true,score:100,rank:1});
  await c.request('submit',body,409);
  const next=await c.start();
  advance(900000);
  await c.request('submit',next,409);
});
test('同曲保留最高分，昵称归一化，同分并列，浏览器可撤回，30 天过期',async t=>{
  const {client,advance}=await setup(t), a=client(), b=client();
  const body=await a.start('Singing'), other=await b.start('Ｓinging');
  advance(16000);
  await a.request('submit',body);
  await b.request('submit',other,409);
  const same=await b.request('submit',{...other,name:'同学甲'});
  assert.equal(same.rank,1);
  const retry=await a.start('Singing');
  advance(16000);
  assert.deepEqual(await a.request('submit',{...retry,cents:Array(42).fill(60)}),
    {updated:false,score:100,rank:1});
  const list=await b.board();
  assert.equal(list.count,2);
  assert.equal(list.rows.filter(x=>x.mine).length,1);
  assert.deepEqual(Object.keys(list.rows[0]).sort(),['mine','name','rank','score']);
  await a.request('remove',{piece:'08'});
  assert.equal((await a.board()).count,1);
  assert.equal((await a.board()).mine,null);
  advance(30*86400000);
  assert.equal((await b.board()).count,0);
});
test('撤回只影响同曲成绩和凭证，其他曲目的挑战仍能提交一次',async t=>{
  const {client,advance}=await setup(t), c=client();
  const original=await c.start();
  advance(16000);
  await c.request('submit',original);
  const {ticket,ttlMs}=await c.request('start',{piece:'19',scheme});
  assert.equal(ttlMs,900000);
  const other={...original,piece:'19',ticket,cents:Array(22).fill(0),timing:timingFor(19),extra:0};
  advance(40000);
  await c.request('remove',{piece:'08'});
  assert.equal((await c.board()).mine,null);
  assert.equal((await c.request('submit',other)).score,100);
  await c.request('submit',other,409);
  const pending=await c.start();
  advance(16000);
  await c.request('remove',{piece:'08'});
  await c.request('submit',pending,409);
  assert.equal((await c.request('board?piece=19')).mine.score,100);
});

test('低覆盖率和非整数偏差无法上榜，错误请求同样限频',async t=>{
  const {client,advance}=await setup(t),c=client(),body=await c.start();
  advance(16000);
  await c.request('submit',{...body,cents:complete.map((x,i)=>i<33?x:null)},400);
  for(const bad of ['0',false,0.2]) await c.request('submit',{...body,cents:complete.map(()=>bad)},400);
  await c.request('submit',body,429);
  advance(61000);
  const result=await c.request('submit',{...body,cents:complete.map((x,i)=>i<34?x:null),timing:timing.map((x,i)=>i<34?x:null)});
  assert.equal(result.score,Sight.grade(complete.map((x,i)=>i<34?x:null),timing.map((x,i)=>i<34?x:null),rows[8],{extraAttacks:0,strictTempo:true}).score);
});
test('只接受综合成绩证据，拒绝旧格式、缺少起音、非法时间和重叠，服务器重算节奏',async t=>{
  const {client,advance}=await setup(t),c=client();
  await c.request('start',{piece:'08'},400);
  const body=await c.start();
  advance(16000);
  const {timing:omit,scheme:old,...legacy}=body;
  await c.request('submit',legacy,400);
  for(const bad of [[],timing.map(()=>null),[[0,600],...timing.slice(1)],[[0,-1],...timing.slice(1)]])
    await c.request('submit',{...body,timing:bad},400);
  advance(61000);
  const shortened=timing.map(([t,d])=>[t,Math.round(d*.2)]);
  const result=await c.request('submit',{...body,timing:shortened,extra:2});
  assert.ok(result.score<100);
  assert.equal(result.score,Sight.grade(complete,shortened,rows[8],{extraAttacks:2,strictTempo:true}).score);
  assert.equal((await c.board()).scheme,scheme);
  await c.request('start',{piece:'08',scheme:'sight-35'},400);
});

test('生产配置仅信任反代地址，设置安全 Cookie，关库再打开仍可查看和撤回',async t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'smf-store-'));
  const file=path.join(dir,'test.sqlite'),origin='https://practice.example';
  const secret=require('node:crypto').randomBytes(32).toString('hex');
  let now=1700000000000,server,base;
  async function start(){
    server=makeServer({file,origin,secret,proxy:true,clock:()=>now});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port+'/api/rank/';
  }
  async function stop(){
    const closed=once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  t.after(async()=>{
    if(server?.listening) await stop();
    for(const ext of ['','-wal','-shm']) if(fs.existsSync(file+ext)) fs.unlinkSync(file+ext);
    fs.rmdirSync(dir);
  });
  const {DatabaseSync}=require('node:sqlite');
  const legacy=new DatabaseSync(file);
  legacy.exec(`
    CREATE TABLE best(piece TEXT,owner TEXT,name TEXT,score INTEGER,saved INTEGER);
    CREATE TABLE sight_best(piece TEXT,owner TEXT,name TEXT,score INTEGER,saved INTEGER);
    CREATE TABLE sight_tickets(token TEXT PRIMARY KEY,owner TEXT UNIQUE,piece TEXT,started INTEGER);
  `);
  legacy.prepare('INSERT INTO best VALUES(?,?,?,?,?)').run('08','legacy','持久化测试',100,now);
  legacy.prepare('INSERT INTO sight_best VALUES(?,?,?,?,?)').run('08','legacy35','旧榜成绩',99,now);
  legacy.prepare('INSERT INTO sight_tickets VALUES(?,?,?,?)').run('oldtok','legacy35','08',now);
  legacy.close();
  await start();
  const headers={origin,'Content-Type':'application/json','X-Practice':'1'};
  const post=(route,body)=>fetch(base+route,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post('start',{piece:'08',scheme})).status,400);
  headers['X-Real-IP']='192.0.2.50';
  const empty=await (await fetch(base+'board?piece=08',{headers})).json();
  assert.deepEqual(empty.rows,[]);
  assert.equal(empty.count,0);
  assert.equal(empty.scheme,'sight-36');
  const r=await post('start',{piece:'08',scheme});
  assert.equal(r.status,200);
  const cookie=r.headers.get('set-cookie');
  assert.match(cookie,/^__Host-smf_rank=.*HttpOnly.*SameSite=Strict.*Secure/);
  headers.Cookie=cookie.split(';')[0];
  now+=16000;
  const body={piece:'08',ticket:(await r.json()).ticket,cents:complete,scheme,timing,extra:0,consent:true,name:'持久化测试'};
  const results=await Promise.all([post('submit',body),post('submit',body)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  await stop();
  await start();
  const getBoard=async()=> (await fetch(base+'board?piece=08',{headers})).json();
  assert.deepEqual((await getBoard()).mine,{score:100,rank:1});
  assert.equal((await post('remove',{piece:'08'})).status,200);
  assert.equal((await getBoard()).count,0);
  const db=new DatabaseSync(file);
  const count=table=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
  assert.equal(count('best'),1);
  assert.equal(count('sight_best'),1);
  now+=30*86400000;
  await stop();await start();
  assert.equal(count('best'),0);
  assert.equal(count('sight_best'),0);
  assert.equal(count('sight_tickets'),0);
  db.close();
});

test('独立浏览器共享同一网络的提交配额',async t=>{
  const {client}=await setup(t);
  for(let i=0;i<10;i++){
    const c=client(),body=await c.start();
    for(let j=0;j<4;j++) await c.request('submit',{...body,consent:false},400);
  }
  const c=client(),body=await c.start();
  await c.request('submit',body,429);
});
