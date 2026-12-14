/* 考前 1 分钟识谱 / 听音速刷小测（复用现有钢琴采样与 Bravura 五线谱） */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const $ = s => document.querySelector(s);
  const PC = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
  const SHARP = new Set([1, 3, 6, 8, 10]);
  const SOL_LIST = [
    { pc: 0, name: 'do', num: '1' },
    { pc: 2, name: 're', num: '2' },
    { pc: 4, name: 'mi', num: '3' },
    { pc: 5, name: 'fa', num: '4' },
    { pc: 7, name: 'sol', num: '5' },
    { pc: 9, name: 'la', num: '6' },
    { pc: 11, name: 'ti', num: '7' },
  ];
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const DEFAULT_SIGHT = [55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 74, 76];
  const DEFAULT_EAR = [60, 62, 64, 65, 67, 69, 71, 72];

  const Q = {
    open: false,
    mode: 'sight',     // 'sight' | 'ear'
    sprint: 'ten',     // 'ten' (10题) | 'timed' (60秒)
    pool: DEFAULT_SIGHT.slice(),
    current: null,     // { midi, pc, shownAt }
    locked: false,
    count: 0,
    correct: 0,
    streak: 0,
    bestStreak: 0,
    times: [],
    wrongCounts: new Map(),
    remainSec: 60,
    timerId: 0,
    nextId: 0,
  };

  function diatonic(midi) {
    const pc = PC[((midi % 12) + 12) % 12];
    return (Math.floor(midi / 12) - 1) * 7 + pc;
  }
  function midiLabel(midi) {
    return NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }
  function solByPc(pc) {
    return (SOL_LIST.find(s => s.pc === pc) || SOL_LIST[0]).name;
  }

  function buildPool() {
    if (Q.mode === 'ear') {
      Q.pool = DEFAULT_EAR.slice();
      return;
    }
    const smf = window.SMF;
    const set = new Set();
    if (smf?.allPieces && smf?.notesOf) {
      for (const p of smf.allPieces()) {
        for (const n of smf.notesOf(p.no)) {
          if (!n || typeof n.p !== 'number') continue;
          const pc = ((n.p % 12) + 12) % 12;
          // 速刷选项为 7 个自然唱名，仅纳入自然音高避免二义性
          if (!SHARP.has(pc) && n.p >= 52 && n.p <= 81) set.add(n.p);
        }
      }
    }
    Q.pool = set.size >= 6 ? [...set].sort((a, b) => a - b) : DEFAULT_SIGHT.slice();
  }

  function drawMiniStaff(midi, reveal, state) {
    const svg = $('#quizSvg');
    if (!svg) return;
    svg.replaceChildren();
    const SP = 13, Y_BOTTOM = 86, D_E4 = 30;
    const add = (tag, attrs, text) => {
      const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      if (text != null) el.textContent = text;
      svg.appendChild(el);
      return el;
    };
    for (let i = 0; i < 5; i++) {
      add('line', { x1: 20, x2: 240, y1: Y_BOTTOM - i * SP, y2: Y_BOTTOM - i * SP, class: 'staff' });
    }
    add('text', { x: 28, y: Y_BOTTOM - SP, class: 'clef' }, '\uE050');

    if (midi == null || !reveal) {
      add('text', { x: 148, y: Y_BOTTOM - 2 * SP + 6, class: 'q-mystery' }, '♪ ?');
      return;
    }
    const gx = 148;
    const d = diatonic(midi);
    const gy = Y_BOTTOM - (d - D_E4) * (SP / 2);
    const colorClass = state === 'ok' ? ' q-ok' : state === 'err' ? ' q-err' : '';

    for (let k = 28; k >= d; k -= 2) {
      add('line', { x1: gx - 15, x2: gx + 15, y1: Y_BOTTOM - (k - D_E4) * (SP / 2), y2: Y_BOTTOM - (k - D_E4) * (SP / 2), class: 'ledger' + colorClass });
    }
    for (let k = 40; k <= d; k += 2) {
      add('line', { x1: gx - 15, x2: gx + 15, y1: Y_BOTTOM - (k - D_E4) * (SP / 2), y2: Y_BOTTOM - (k - D_E4) * (SP / 2), class: 'ledger' + colorClass });
    }
    add('ellipse', {
      cx: gx, cy: gy, rx: 8.5, ry: 6,
      class: 'head' + colorClass,
      transform: 'rotate(-13 ' + gx + ' ' + gy + ')',
    });
    const up = gy > Y_BOTTOM - 2 * SP + 0.1;
    const sx = gx + (up ? 7 : -7);
    add('line', { x1: sx, x2: sx, y1: gy + (up ? -3 : 3), y2: up ? gy - 3.3 * SP : gy + 3.3 * SP, class: 'stem' + colorClass });
    if (state) {
      const pc = ((midi % 12) + 12) % 12;
      add('text', { x: gx, y: 122, class: 'q-ans' + colorClass }, solByPc(pc) + ' · ' + midiLabel(midi));
    }
  }

  function playNote(midi, dur = 0.85) {
    if (window.SMF?.playMidi) return window.SMF.playMidi(midi, dur, 'piano').catch(() => {});
    if (window.SMF?.note) return window.SMF.note(midi, dur).catch(() => {});
  }

  function cancelQuestion() {
    clearTimeout(Q.nextId);
    cancelAnimationFrame(Q.promptFrame);
    Q.current = null;
    Q.locked = true;
    window.SMF?.stopPreviews();
  }

  async function playEarPrompt() {
    const question = Q.current;
    if (!question || Q.mode !== 'ear' || question.answered) return;
    Q.locked = true;
    const token = question.token = Symbol();
    $('#quizFb').textContent = '先听主音 do，再听题音…';
    let result;
    try { result = await window.SMF.earPrompt(question.midi); } catch {}
    if (question !== Q.current || token !== question.token) return;
    if (!result) {
      $('#quizFb').textContent = '题音加载失败，请点「重听本题」重试';
      return;
    }
    function ready() {
      if (question !== Q.current || token !== question.token) return;
      if (result.ctx.currentTime < result.at) {
        Q.promptFrame = requestAnimationFrame(ready);
        return;
      }
      question.shownAt = performance.now();
      Q.locked = false;
      $('#quizFb').textContent = '请选择第二个音的唱名';
    }
    ready();
  }

  function syncTopStats() {
    const prog = $('#quizProg'), sc = $('#quizScore'), tm = $('#quizTimer');
    if (prog) prog.textContent = Q.sprint === 'ten' ? ('第 ' + Math.min(10, Q.count + 1) + ' / 10 题') : ('已答 ' + Q.count + ' 题');
    if (sc) sc.textContent = '正确 ' + Q.correct + (Q.streak >= 2 ? ' · 连对 ' + Q.streak : '');
    if (tm) {
      tm.hidden = Q.sprint !== 'timed';
      tm.textContent = Q.remainSec + 's';
    }
  }

  function finishRound() {
    clearInterval(Q.timerId); Q.timerId = 0;
    clearTimeout(Q.nextId); Q.nextId = 0;
    cancelQuestion();
    const sum = $('#quizSummary'), body = $('#quizBody');
    if (body) body.hidden = true;
    if (!sum) return;
    sum.hidden = false;
    const acc = Q.count ? Math.round((Q.correct / Q.count) * 100) : 0;
    const avg = Q.times.length ? (Q.times.reduce((a, b) => a + b, 0) / Q.times.length / 1000).toFixed(2) : '—';
    const weak = [...Q.wrongCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([m]) => solByPc(((m % 12) + 12) % 12) + '(' + midiLabel(m) + ')').join('、');
    if (!Q.count) {
      $('#quizStatLine').textContent = '本轮未作答 · 暂无结果';
      $('#quizWeakLine').textContent = '准备好后再来一轮';
      return;
    }
    $('#quizStatLine').textContent = '完成 ' + Q.count + ' 题 · 正确率 ' + acc + '% · 最高连对 ' + Q.bestStreak + ' · 平均反应 ' + avg + ' 秒';
    $('#quizWeakLine').textContent = weak ? ('易错音重点复盘：' + weak) : '全部稳稳命中，考前状态很棒！';
  }

  function nextQuestion() {
    clearTimeout(Q.nextId); Q.nextId = 0;
    if (Q.sprint === 'ten' && Q.count >= 10) { finishRound(); return; }
    Q.locked = false;
    let pick = Q.pool[Math.floor(Math.random() * Q.pool.length)];
    if (Q.pool.length > 1 && Q.current && pick === Q.current.midi) {
      const alt = Q.pool.filter(m => m !== Q.current.midi);
      pick = alt[Math.floor(Math.random() * alt.length)];
    }
    Q.current = { midi: pick, pc: ((pick % 12) + 12) % 12, shownAt: performance.now() };
    document.querySelectorAll('#quizChoices button').forEach(b => b.classList.remove('ok', 'err'));
    const fb = $('#quizFb');
    if (fb) {
      fb.textContent = Q.mode === 'sight' ? '看五线谱，选出对应唱名（支持数字键 1–7）' : '先听主音 do，再辨别第二个音的唱名';
      fb.dataset.kind = '';
    }
    const earCtrls = $('#quizEarCtrls');
    if (earCtrls) earCtrls.hidden = Q.mode !== 'ear';
    drawMiniStaff(Q.current.midi, Q.mode === 'sight', '');
    syncTopStats();
    if (Q.mode === 'ear') playEarPrompt();
  }

  function answer(pc) {
    if (!Q.open || Q.locked || !Q.current) return;
    if (Q.sprint==='timed' && performance.now()>=Q.deadline) { finishRound(); return; }
    Q.locked = true;
    Q.current.answered = true;
    window.SMF?.stopPreviews();
    const elapsed = performance.now() - Q.current.shownAt;
    Q.times.push(elapsed);
    Q.count++;
    const right = pc === Q.current.pc;
    const btn = document.querySelector('#quizChoices button[data-pc="' + pc + '"]');
    const rightBtn = document.querySelector('#quizChoices button[data-pc="' + Q.current.pc + '"]');
    const fb = $('#quizFb');
    if (right) {
      Q.correct++;
      Q.streak++;
      if (Q.streak > Q.bestStreak) Q.bestStreak = Q.streak;
      if (btn) btn.classList.add('ok');
      if (fb) { fb.textContent = '✓ 正确！' + solByPc(Q.current.pc) + '（' + midiLabel(Q.current.midi) + '）'; fb.dataset.kind = 'ok'; }
    } else {
      Q.streak = 0;
      Q.wrongCounts.set(Q.current.midi, (Q.wrongCounts.get(Q.current.midi) || 0) + 1);
      if (btn) btn.classList.add('err');
      if (rightBtn) rightBtn.classList.add('ok');
      if (fb) { fb.textContent = '✗ 正确答案是 ' + solByPc(Q.current.pc) + '（' + midiLabel(Q.current.midi) + '）'; fb.dataset.kind = 'err'; }
    }
    drawMiniStaff(Q.current.midi, true, right ? 'ok' : 'err');
    playNote(Q.current.midi, 0.7);
    syncTopStats();
    Q.nextId = setTimeout(nextQuestion, right ? 620 : 1150);
  }

  function startRound() {
    clearInterval(Q.timerId); Q.timerId = 0;
    clearTimeout(Q.nextId); Q.nextId = 0;
    cancelQuestion();
    buildPool();
    Q.count = 0; Q.correct = 0; Q.streak = 0; Q.bestStreak = 0;
    Q.times = []; Q.wrongCounts.clear();
    Q.remainSec = 60;
    const sum = $('#quizSummary'), body = $('#quizBody');
    if (sum) sum.hidden = true;
    if (body) body.hidden = false;
    document.querySelectorAll('#quizModes button').forEach(b => b.classList.toggle('on', b.dataset.qmode === Q.mode));
    document.querySelectorAll('#quizSprints button').forEach(b => b.classList.toggle('on', b.dataset.qsprint === Q.sprint));
    if (Q.sprint === 'timed') {
      const deadline = Q.deadline = performance.now() + 60000;
      Q.timerId = setInterval(() => {
        Q.remainSec = Math.max(0,Math.ceil((deadline-performance.now())/1000));
        syncTopStats();
        if (Q.remainSec <= 0) finishRound();
      }, 200);
    }
    nextQuestion();
  }

  function openModal() {
    const mask = $('#quizMask'), dlg = $('#quizDialog');
    if (!dlg) return;
    window.SMF?.prepareQuiz();
    Q.open = true;
    if (mask) mask.classList.add('open');
    dlg.classList.add('open');
    window.practiceDialog(dlg,true);
    startRound();
  }

  function closeModal() {
    Q.open = false;
    cancelQuestion();
    clearInterval(Q.timerId); Q.timerId = 0;
    clearTimeout(Q.nextId); Q.nextId = 0;
    const mask = $('#quizMask'), dlg = $('#quizDialog');
    if (mask) mask.classList.remove('open');
    if (dlg) { dlg.classList.remove('open'); window.practiceDialog(dlg,false); }
  }

  function init() {
    const choices = $('#quizChoices');
    if (choices) {
      choices.replaceChildren();
      for (const item of SOL_LIST) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.pc = String(item.pc);
        b.innerHTML = '<b>' + item.name + '</b><em>' + item.num + '</em>';
        b.addEventListener('click', () => answer(item.pc));
        choices.appendChild(b);
      }
    }
    if ($('#quizBtn')) $('#quizBtn').addEventListener('click', openModal);
    if ($('#quizClose')) $('#quizClose').addEventListener('click', closeModal);
    if ($('#quizMask')) $('#quizMask').addEventListener('click', closeModal);
    if ($('#quizAgain')) $('#quizAgain').addEventListener('click', startRound);
    if ($('#quizRefDo')) $('#quizRefDo').addEventListener('click', () => { if (!Q.locked) playNote(60, 0.7); });
    if ($('#quizReplay')) $('#quizReplay').addEventListener('click', () => { if (Q.current) playEarPrompt(); });
    document.querySelectorAll('#quizModes button').forEach(b => b.addEventListener('click', () => {
      Q.mode = b.dataset.qmode;
      startRound();
    }));
    document.querySelectorAll('#quizSprints button').forEach(b => b.addEventListener('click', () => {
      Q.sprint = b.dataset.qsprint;
      startRound();
    }));
    window.addEventListener('keydown', e => {
      if (!Q.open) return;
      if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeModal(); return; }
      if (e.code === 'Space' && Q.mode === 'ear' && e.target.tagName !== 'BUTTON') { e.preventDefault(); if (Q.current) playEarPrompt(); return; }
      const digit = e.key >= '1' && e.key <= '7' ? Number(e.key) - 1 : -1;
      if (digit >= 0 && SOL_LIST[digit]) {
        e.preventDefault();
        e.stopImmediatePropagation();
        answer(SOL_LIST[digit].pc);
      }
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.PracticeQuiz = { open: openModal, close: closeModal };
})();
