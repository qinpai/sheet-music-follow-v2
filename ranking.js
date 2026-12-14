// Ordinary practice never contacts the ranking service.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('rankDialog'), form = $('rankForm');
  let piece, attempt, busy=false, launching=false, returnToReport=false, view=0;
  let reportPiece=null, expiryTimer, expiresAt=0;
  async function api(path, data) {
    const ctrl=new AbortController();
    const timeout=setTimeout(()=>ctrl.abort(),9000);
    try {
      const response=await fetch('api/rank/'+path, {
        method:data?'POST':'GET', credentials:'same-origin', cache:'no-store',
        redirect:'error',signal:ctrl.signal,
        headers:data ? {'Content-Type':'application/json','X-Practice':'1'} : {},
        body:data ? JSON.stringify(data) : undefined
      });
      if (response.status===429) {
        const wait=Number(response.headers.get('Retry-After'));
        throw new Error(wait>0 ? '请求过多，请在 '+wait+' 秒后重试。' : '操作过于频繁，请稍后再试。');
      }
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error();
      const result=await response.json();
      if (!response.ok) throw new Error(result.error || '请求未完成');
      return result;
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError || err.name==='AbortError' || !err.message) {
        throw new Error('当前站点未连接排行榜服务，本地练习和评分仍可使用。');
      }
      throw err;
    } finally { clearTimeout(timeout); }
  }

  function discard() {
    reportPiece=null;
    clearForm();
  }
  function clearForm() {
    clearTimeout(expiryTimer);
    attempt=null;
    form.hidden=true;
    form.reset();
  }
  function finish(message, detail='') {
    clearForm();
    $('rankEligibility').textContent=message;
    $('rankResult').textContent=detail;
    validate();
  }
  function checkExpiry() {
    if (attempt && !busy && Date.now()>=expiresAt) finish('挑战已过期，请重新挑战。');
  }
  function report(ticket, info, cents, grade, timing) {
    clearForm();
    reportPiece=info.no;
    $('rankResult').textContent='';
    const enough=timing && grade.valid*5>=info.noteCount*4 && grade.hits*5>=info.noteCount*4 && cents.length===info.noteCount;
    attempt=ticket && enough ? {ticket,piece:info.no,cents,timing,scheme:SightReading.version} : null;
    form.hidden=!attempt;
    if (attempt) expiryTimer=setTimeout(checkExpiry,Math.max(0,expiresAt-Date.now()));
    $('rankEligibility').textContent=attempt ? '挑战完成 · 可自愿上榜，提交前不会发送成绩。' :
      ticket ? '音高或独立起音覆盖不足 80%，本轮仅保留本地评分。' :
      '仅保留本地练习分。点「综合视唱榜」可另开挑战。';
    validate();
  }
  function validate() {
    const nickname=$('rankName').value.trim().normalize('NFKC');
    const valid=/^[\p{Script=Han}a-zA-Z0-9_]{2,12}$/u.test(nickname);
    $('rankName').setAttribute('aria-invalid',String(!!nickname && !valid));
    $('rankSend').disabled=busy || !attempt || !$('rankConsent').checked || !valid;
    $('rankName').disabled=$('rankConsent').disabled=busy;
  }
  form.addEventListener('input',validate);
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    checkExpiry();
    validate();
    if ($('rankSend').disabled) return;
    const current=attempt;
    const name=$('rankName').value.trim();
    busy=true;
    validate();
    $('rankResult').textContent='提交中…';
    try {
      const result=await api('submit',{...current,name,consent:true});
      if (current!==attempt) return;
      finish('成绩已处理',(result.updated?'已上榜':'已保留更高或相同成绩')+
        ' · 最高 '+result.score+' 分 · 第 '+result.rank+' 名');
    } catch(err) {
      if (current===attempt) $('rankResult').textContent=err.message;
    } finally { busy=false; checkExpiry(); validate(); }
  });

  async function refresh() {
    const seq=++view;
    $('rankStatus').textContent='正在读取…';
    $('rankList').replaceChildren();
    $('rankRemove').hidden=true;
    $('rankStart').disabled=true;
    try {
      const result=await api('board?piece='+encodeURIComponent(piece.no));
      if (seq!==view) return;
      if(result.scheme!==SightReading.version)throw Error('服务器尚未更新综合视唱榜，请联系维护者。');
      $('rankStatus').textContent=result.mine ? '我的最高分 '+result.mine.score+' · 第 '+result.mine.rank+' 名' :
        result.rows.length ? '共 '+result.count+' 条成绩' : '还没有成绩，来试试第一名吧。';
      $('rankRemove').hidden=!result.mine;
      $('rankStart').disabled=false;
      for (const row of result.rows) {
        const li=document.createElement('li');
        if (row.mine) li.className='mine';
        const label=document.createElement('span'), score=document.createElement('strong');
        label.textContent=row.name+(row.mine?'（我）':'');
        score.textContent=row.score+' 分';
        li.append(String(row.rank).padStart(2,'0')+'　',label,score);
        $('rankList').appendChild(li);
      }
    } catch(err) { if (seq===view) $('rankStatus').textContent=err.message; }
  }
  function open() {
    if (launching) return;
    if (!$('moreMenu').hidden) $('moreClose').click();
    returnToReport=$('prDialog').classList.contains('open');
    if (returnToReport) {
      $('prDialog').classList.remove('open');
      $('prMask').classList.remove('open');
    }
    window.SMF.pause();
    window.PitchMeter.stop(!window.PitchMeter.isActive() && !$('pitchBar').hidden);
    piece=window.SMF.pieceInfo();
    $('rankTitle').textContent='综合视唱榜 · '+piece.title;
    panel.hidden=$('rankMask').hidden=false;
    panel.classList.add('open');
    panel.scrollTop=0;
    window.practiceDialog(panel,true);
    refresh();
  }
  function close() {
    view++;
    if (launching) window.PitchMeter.stop();
    launching=false;
    panel.hidden=$('rankMask').hidden=true;
    panel.classList.remove('open');
    if (returnToReport) {
      reopen();
      $('prDialog').classList.add('open');
      $('prMask').classList.add('open');
      returnToReport=false;
    }
    window.practiceDialog(panel,false);
  }
  $('rankStart').onclick=async ()=>{
    if (launching) return;
    const seq=++view;
    returnToReport=false;
    launching=true;
    $('rankStart').disabled=true;
    $('rankRemove').hidden=true;
    $('rankStatus').textContent='请允许麦克风，准备开始…';
    try {
      const ok=await window.PitchMeter.challenge(async()=>{
        const start=Date.now();
        const result=await api('start',{piece:piece.no,scheme:SightReading.version});
        if(result.scheme!==SightReading.version || !result.ticket)throw Error('请更新排行榜服务。');
        if (seq===view) expiresAt=start+(result.ttlMs ?? 900000);
        return result.ticket;
      });
      if (seq!==view) return;
      launching=false;
      close();
      if (!ok && window.PitchMeter.isActive()) window.PitchMeter.stop();
    } catch(err) {
      if (seq!==view) return;
      launching=false;
      $('rankStatus').textContent=err.message;
      $('rankStart').disabled=false;
    }
  };
  $('rankRemove').onclick=async()=>{
    if (!confirm('撤回本浏览器在这首曲目的公开成绩？本曲待提交的挑战也会取消。')) return;
    const seq=++view;
    $('rankRemove').disabled=true;
    $('rankStart').disabled=true;
    try {
      const no=piece.no;
      await api('remove',{piece:no});
      if (reportPiece===no) finish('已撤回本曲公开成绩');
      if (seq===view) await refresh();
    } catch(err) {
      if (seq===view) {
        $('rankStatus').textContent=err.message;
        $('rankStart').disabled=false;
      }
    } finally { $('rankRemove').disabled=false; }
  };
  $('rankOpen').onclick=$('prRank').onclick=open;
  $('rankMask').onclick=$('rankClose').onclick=close;
  panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();close();}});
  function reopen() {
    checkExpiry();
    $('rankConsent').checked=false;
    validate();
  }
  window.RankBoard={report,reopen,discard};
})();
