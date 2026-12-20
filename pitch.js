/* 本地分析音高和节奏。仅自愿提交时由 ranking.js 发送评分依据。 */
(function () {
  'use strict';

  if(!window.Melody || !window.SightReading)return;
  const NS = 'http://www.w3.org/2000/svg';
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const $ = s => document.querySelector(s);

  const P = {
    active: false, generation: 0, pending: false, scope: [], mode: '',
    needRelease: null, history: null,
    panel: 'mock', mock: false, mockRate: 1, wasMock: false, wasMockRate: 1,
    rhythm: new window.SightReading.Rhythm(),
    accompany: false, usedGuide: false, ticket: null, ticketPromise: null,
    completed: false, interrupted: false,
    tuning: 'relative', melody: new window.Melody(),
    deviceId: '',
    ctx: null,
    ownsCtx: false,
    stream: null,
    source: null,
    analyser: null,
    silentGain: null,
    buf: null,
    byteBuf: null,
    raf: 0,
    recent: [],
    lastPieceNo: null,
    lastAdvanceAt: 0,
    weakBars: [],
    worstBar: null,
    startedAt: 0,
    everHeardSignal: false,
    lastSignalAt: 0,
    lastVoiceAt: 0,
    silentFrames: 0,
  };

  const UA = navigator.userAgent || '';
  const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(UA);
  const IS_IN_APP = /MicroMessenger|QQ\/|MQQBrowser.*TBS|DingTalk|Weibo|AlipayClient|aweme|ByteLocale/i.test(UA);

  function midiName(m) {
    return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  }

  function yinDetect(rawBuf, sampleRate) {
    const n = rawBuf.length;
    // 1. 去直流偏置 + 计算原始 RMS
    let mean = 0;
    for (let i = 0; i < n; i++) mean += rawBuf[i];
    mean /= n;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = rawBuf[i] - mean;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / n);
    if (rms < 0.0025) return { rms, pitch: null };

    // 2. 轻量 1 阶低通滤波（~950 Hz）压制高频齿音与 3 次以上泛音，保留人声基频
    const buf = new Float32Array(n);
    const rc = 1 / (2 * Math.PI * 950);
    const dt = 1 / sampleRate;
    const alpha = dt / (rc + dt);
    let prev = rawBuf[0] - mean;
    buf[0] = prev;
    for (let i = 1; i < n; i++) {
      prev += alpha * ((rawBuf[i] - mean) - prev);
      buf[i] = prev;
    }

    const half = n >> 1;
    const tauMin = Math.max(8, Math.floor(sampleRate / 980));
    const tauMax = Math.min(half - 2, Math.ceil(sampleRate / 75));
    if (tauMax <= tauMin) return { rms, pitch: null };

    const diff = new Float32Array(tauMax + 1);
    for (let tau = tauMin; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < half; i++) {
        const d = buf[i] - buf[i + tau];
        sum += d * d;
      }
      diff[tau] = sum;
    }

    const cmnd = new Float32Array(tauMax + 1);
    let running = 0;
    cmnd[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      running += diff[tau];
      cmnd[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
    }

    // 3. 全局最优谷值引导寻基频：避免在弱基频/强 3 次泛音时提前锁死到纯五度泛音
    let globalMin = 1;
    let globalTau = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau] < globalMin) {
        globalMin = cmnd[tau];
        globalTau = tau;
      }
    }
    if (globalTau < 0 || globalMin > 0.40) return { rms, pitch: null };

    const acceptLimit = Math.min(0.30, Math.max(0.13, globalMin * 1.52));
    let bestTau = globalTau;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau] <= acceptLimit) {
        while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
        bestTau = tau;
        break;
      }
    }

    // 抛物线插值提高音分精度
    let refined = bestTau;
    if (bestTau > tauMin && bestTau < tauMax) {
      const s0 = cmnd[bestTau - 1], s1 = cmnd[bestTau], s2 = cmnd[bestTau + 1];
      const denom = 2 * s1 - s2 - s0;
      if (Math.abs(denom) > 1e-6) refined = bestTau + (s2 - s0) / (2 * denom);
    }
    const hz = sampleRate / refined;
    if (!(hz >= 70 && hz <= 980)) return { rms, pitch: null };
    return { rms, pitch: { hz, midi: 69 + 12 * Math.log2(hz / 440), clarity: 1 - cmnd[bestTau] } };
  }

  function median(arr) {
    const a = arr.slice().sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function resetStats() {
    P.melody = new window.Melody(P.tuning);
    P.scope = [];
    P.rhythm = new SightReading.Rhythm();
    P.wasMock = false;
    P.wasMockRate = 1;
    for (const item of document.querySelectorAll('#prCheck input')) item.checked = false;
    P.recent.length = 0;
    P.lastAdvanceAt = 0;
    P.completed = false;
    window.RankBoard?.discard?.();
    P.needRelease = null;
    P.weakBars = [];
    P.worstBar = null;
    const rep = $('#pitchReport'), flagBtn = $('#pitchFlagWeak');
    if (rep) rep.textContent = '';
    if (flagBtn) flagBtn.hidden = true;
  }

  const relative = () => P.tuning === 'relative';
  function shiftLabel(cents) {
    if (Math.abs(cents) < 5) return '接近原调';
    return (cents > 0 ? '升 ' : '降 ') + +(Math.abs(cents) / 100).toFixed(1) + ' 个半音';
  }

  const assessing = () => P.mock;
  const guideAllowed = () => !window.SMF?.isWaitMode?.() && !window.SMF?.isExam?.() && !assessing();
  const guideEnabled = () => P.accompany && guideAllowed();

  function setPanel(panel) {
    P.panel = panel === 'practice' ? 'practice' : 'mock';
    if (P.panel === 'mock' && P.accompany) {
      P.accompany = false;
      window.SMF?.refreshGuide?.();
    }
    syncGuide();
  }

  function syncGuide() {
    const wait = !!window.SMF?.isWaitMode?.();
    const effective = wait ? 'practice' : P.panel;
    const bar = $('#pitchBar');
    if (bar) {
      bar.dataset.panel = effective;
      bar.dataset.wait = wait ? '1' : '0';
    }
    const tabMock = $('#tabMock'), tabGuide = $('#tabGuide');
    if (tabMock && tabGuide) {
      tabMock.classList.toggle('on', effective === 'mock');
      tabMock.setAttribute('aria-selected', String(effective === 'mock'));
      tabGuide.classList.toggle('on', effective === 'practice');
      tabGuide.setAttribute('aria-selected', String(effective === 'practice'));
    }
    const btn = $('#pitchGuide');
    if (btn) {
      btn.disabled = !guideAllowed();
      btn.setAttribute('aria-pressed', String(guideEnabled()));
      btn.textContent = guideEnabled() ? '唱名伴奏 · 开' : '唱名伴奏 · 关';
      btn.title = btn.disabled ? '跟弹、抽考和模考不播放唱名' : '开关唱名伴奏，建议戴耳机';
    }
    if ($('#pitchMode')) $('#pitchMode').disabled = assessing();
    if (bar) bar.classList.toggle('assessing', assessing());
    window.SMF?.refreshTakeHints?.();
    document.body.classList.toggle('independent-take', assessing());
    if (bar) bar.classList.toggle('rank-notice', assessing() || !!P.interrupted);
    const hint = $('#pitchHint');
    if (hint) {
      hint.textContent = P.mock
        ? (Math.abs(P.mockRate - 1) <= .005 ? '模考中（原速可上榜）· 暂停或跳转会退出' : '模考中 · 暂停或跳转会退出')
        : P.interrupted ? '已退出模考，本轮仅供练习'
        : effective === 'mock' ? '纯谱、无伴奏、无实时纠错 · 选原速整曲完成后可提交上榜'
        : !guideAllowed() ? '跟弹和抽考不播放唱名'
        : guideEnabled() ? (relative() && P.melody.offset === null ? '先独唱定调，再跟唱 · 建议戴耳机' : '唱名伴奏已开启 · 建议戴耳机') : '';
    }
  }

  function interruptRank() {
    if (!assessing()) return;
    P.interrupted = true;
    P.mock = false;
    P.ticket = null;
    P.ticketPromise = null;
    syncGuide();
  }

  function guide() {
    const wait = window.SMF?.isWaitMode?.();
    if (!relative()) return '按谱面音高唱，建议戴耳机';
    if (P.mock && P.melody.offset === null) return '模考 · 请按谱起唱';
    if (P.melody.offset !== null) return '已定调 · ' + shiftLabel(P.melody.offset);
    return wait ? '首音自定，唱稳后推进' : guideEnabled() ? '先唱 3 音，定调后加入伴奏' : '播放后任选起音，按谱唱唱名';
  }

  function beginRound() {
    interruptRank();
    const old = computeSummary();
    if (old && old.captureOk !== false) {
      P.history = { tuning: P.melody.mode, no: P.lastPieceNo, total: old.total, hit: old.hit, expected: old.expected };
    }
    resetStats();
    const smf = window.SMF;
    P.lastPieceNo = smf?.pieceInfo()?.no;
    smf?.refreshWaitLabel?.();
    P.scope = smf?.practiceNotes?.() || [];
    P.mode = smf?.practiceMode?.() || '辅助练习';
    P.usedGuide = P.active && guideEnabled();
    syncGuide();
    if (P.active) updateGauge(null, guide(), '', 'idle');
  }

  // A loop can include every attack but stop midway through a tied final note.
  function isFullPiece(info) {
    if (!info || P.scope.length !== info.noteCount) return false;
    const notes = window.SMF.notesOf(info.no);
    return P.scope.every((n, i) => n.s === notes[i].s && n.d === notes[i].d);
  }

  function computeSummary() {
    const smf = window.SMF;
    const info = smf?.pieceInfo?.();
    const isWaitOrSingle = P.mode === '逐音练习' || P.scope.length < 2;
    let result, timing = null, cents, grade, extraAttacks = 0, uncertainRepeats = [], scale = 1;
    let captureOk = true, captureReason = '';

    if (isWaitOrSingle) {
      result = P.melody.result();
      if (!result) return null;
      const values = new Map(result.notes.map(n => [n.index, n.cents]));
      cents = P.scope.map(n => values.get(n.index) ?? null);
      grade = SightReading.grade(cents, null, P.scope, P.tuning);
    } else {
      const matched = P.rhythm.match(P.scope, { allowTempoFit: true });
      scale = matched.scale || 1;
      extraAttacks = matched.extraAttacks || 0;
      uncertainRepeats = matched.uncertainRepeats || [];
      captureOk = matched.capture.ok && !matched.ambiguous;
      captureReason = !matched.capture.ok ? matched.capture.reason
        : matched.ambiguous ? '检测到多种冲突的节拍对齐结果，本次暂不出可排名总分，请按稳定速度重测。' : '';

      const items = [];
      for (let i = 0; i < P.scope.length; i++) {
        if (matched.rawDiffs[i] != null && matched.timing[i] != null) {
          const n = P.scope[i];
          items.push({
            index: n.index, p: n.p, s: n.s, d: n.d, bar: n.bar,
            name: smf?.solfaOf?.(n.p)?.name || midiName(n.p),
            rawDiff: matched.rawDiffs[i]
          });
        }
      }
      result = window.Melody.fromMatched(items, P.tuning);
      if (!result) {
        if (!captureOk) {
          return {
            captureOk: false, captureReason, notes: [], offset: 0, intervals: [], keyChanged: false,
            hit: 0, expected: P.scope.length, total: 0, pct: 0, avgAbs: 0, medianBias: 0,
            byBar: new Map(), weakBars: [], topWeakBars: [], worstBar: null,
            cents: P.scope.map(() => null), timing: matched.timing, grade: null,
            rhythmBars: new Map(), extraAttacks, uncertainRepeats, scale
          };
        }
        return null;
      }
      const values = new Map(result.notes.map(n => [n.index, n.cents]));
      cents = P.scope.map(n => values.get(n.index) ?? null);
      timing = matched.timing;
      const strictTempo = P.mock && Math.abs(P.mockRate - 1) <= .005 && isFullPiece(info);
      grade = SightReading.grade(cents, timing, P.scope, {
        mode: P.tuning, extraAttacks, strictTempo, uncertainRepeats
      });
      grade.scale = scale;
    }

    const { notes, offset, intervals, keyChanged = false } = result;
    const expected = P.scope.length || notes.length;
    const hit = notes.filter(n => n.ok).length;
    const pct = Math.round(hit * 100 / notes.length);
    const avgAbs = Math.round(notes.reduce((s, n) => s + Math.abs(n.cents), 0) / notes.length);
    const medianBias = Math.round(median(notes.map(n => n.cents)));

    const byBar = new Map();
    for (const n of notes) {
      let b = byBar.get(n.bar);
      if (!b) {
        b = { bar: n.bar, notes: [], miss: 0, absSum: 0, signedSum: 0, worstCents: 0 };
        byBar.set(n.bar, b);
      }
      b.notes.push(n);
      if (!n.ok) b.miss++;
      b.absSum += Math.abs(n.cents);
      b.signedSum += n.cents;
      if (Math.abs(n.cents) > Math.abs(b.worstCents)) b.worstCents = n.cents;
    }

    const rhythmBars = new Map();
    const barIssuesCount = new Map();
    for (const issue of grade.issues || []) {
      const bar = P.scope[issue.i].bar;
      if (!rhythmBars.has(bar)) rhythmBars.set(bar, issue.reason);
      barIssuesCount.set(bar, (barIssuesCount.get(bar) || 0) + 1);
    }

    const barList = [...byBar.values()].map(b => {
      b.avgAbs = Math.round(b.absSum / b.notes.length);
      b.avgSigned = Math.round(b.signedSum / b.notes.length);
      return b;
    });

    // Rank bars for the first-screen "top 2 weakest bars" highlight.
    const allBars = [...new Set(P.scope.map(n => n.bar))];
    const barScores = [];
    for (const bar of allBars) {
      const b = byBar.get(bar);
      const expInBar = P.scope.filter(n => n.bar === bar).length;
      const missingInBar = expInBar - (b ? b.notes.length : 0);
      const pitchMiss = b ? b.miss : 0;
      const rCount = barIssuesCount.get(bar) || 0;
      const severity = pitchMiss * 3 + missingInBar * 2.5 + rCount * 2 + (b ? Math.abs(b.worstCents) / 200 : 0);
      if (pitchMiss > 0 || missingInBar > 0 || rCount > 0) {
        const reason = rhythmBars.get(bar)
          || (pitchMiss > 0 ? (b.worstCents > 0 ? '偏高' : '偏低') : '有漏唱');
        barScores.push({ bar, severity, reason });
      }
    }
    barScores.sort((a, b) => b.severity - a.severity || a.bar - b.bar);
    const topWeakBars = barScores.slice(0, 2);

    const weakBars = barList.filter(b => b.miss > 0).map(b => b.bar).sort((a, b) => a - b);
    for (const bar of rhythmBars.keys()) if (!weakBars.includes(bar)) weakBars.push(bar);
    weakBars.sort((a, b) => a - b);
    const worstBar = topWeakBars[0]?.bar ?? weakBars[0] ?? null;

    return {
      notes, offset, intervals, keyChanged, hit, expected, total: notes.length, pct, avgAbs, medianBias,
      byBar, weakBars, topWeakBars, worstBar, cents, timing, grade, rhythmBars,
      extraAttacks, uncertainRepeats, scale, captureOk, captureReason
    };
  }

  function buildAdvice(summary, info, allNotes) {
    const items = [];
    const smf = window.SMF;
    if (summary.keyChanged) {
      items.push({
        kind: 'warn', tag: '中途调高变化',
        text: '演唱中途出现明显换调，系统已按最早稳定乐句定调并计入调高稳定项扣分。'
      });
    }
    const missing = summary.expected - summary.total;
    if (missing > 0) {
      const repCount = summary.uncertainRepeats?.length || 0;
      items.push({
        kind: 'warn', tag: '未确认完成 ' + missing + ' 音',
        text: repCount
          ? '其中 ' + repCount + ' 处连续同音未确认第二次起音，其余位置未检测到稳定发声。'
          : '有 ' + missing + ' 个音未检测到稳定发声，建议从薄弱小节放慢重练。'
      });
    }
    for (const [bar, reason] of [...summary.rhythmBars].slice(0, 3)) {
      items.push({
        kind: 'warn', tag: '第 ' + (bar + 1) + ' 小节 · ' + reason,
        text: reason === '未确认第二次起音'
          ? '该小节连续同音未检测到重新起音，请用清晰唱名分开唱出。'
          : '放慢一遍，按拍唱清每次起音和收音。',
        action: { label: '从此节重练', run: () => { closeReportModal(); smf.loopBar(bar); } }
      });
    }
    if (summary.total < 5) {
      items.push({ kind:'info', tag:'样本较少', text:'请连续唱完几个小节再查看趋势。' });
      return items;
    }
    const worst = summary.intervals.filter(i=>!i.ok).sort((a,b)=>Math.abs(b.error)-Math.abs(a.error))[0];
    if (worst && relative()) {
      const first = allNotes?.[worst.from], second = allNotes?.[worst.to];
      const pair = first && second ? smf.solfaOf(first.p).name + ' → ' + smf.solfaOf(second.p).name : '';
      items.push({kind:'warn',tag:'单练相邻两音 ' + pair,
        text:'全曲第 ' + (worst.to+1) + ' 音（第 ' + (worst.bar+1) + ' 小节）相对前音偏' +
          (worst.error>0?'高':'低') + Math.abs(worst.error) + '¢。连唱这两个音，再接回整句。'});
    }
    if (summary.weakBars.length) {
      const b = summary.worstBar;
      items.push({kind:'warn', tag:'分段重练', text:'第 ' + (b+1) + ' 小节偏差较大。先听示范，再关掉提示独立唱。',
        action:{label:'循环此小节',run:()=>{closeReportModal();smf.loopBar(b);}}});
      if (info && info.curBpm > info.bpm * .8) items.push({kind:'info',tag:'放慢速度',
        text:'试着放慢到原速的 75%，确认每个音后再提速。',
        action:{label:'切到慢练',run:()=>{closeReportModal();smf.setSpeedRate(.75);}}});
    } else if (!missing) {
      items.push({kind:'ok',tag:'本段音高均在练习范围内', text:'请自行核对唱名，换曲抽考或再独立唱一遍。'});
    }
    if (Math.abs(summary.medianBias)>=28) items.push({kind:'info',tag:summary.medianBias>0?'整体偏高':'整体偏低',text:'听主音后，重新核对起音位置。'});
    return items;
  }

  function renderAdvice(box, summary, info) {
    if (!box) return;
    box.replaceChildren();
    const allNotes = window.SMF?.currentNotes?.() || [];
    const list = buildAdvice(summary, info, allNotes);
    for (const item of list) {
      const row = document.createElement('div');
      row.className = 'pr-adv-item';
      row.dataset.kind = item.kind;
      const body = document.createElement('div');
      body.className = 'pr-adv-body';
      const tag = document.createElement('span');
      tag.className = 'pr-adv-tag';
      tag.textContent = item.tag;
      const txt = document.createElement('span');
      txt.textContent = item.text;
      body.append(tag, txt);
      row.appendChild(body);
      const btns = [item.action, item.action2].filter(Boolean);
      if (btns.length) {
        const acts = document.createElement('div');
        acts.className = 'pr-adv-acts';
        for (const a of btns) {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = a.label;
          b.addEventListener('click', a.run);
          acts.appendChild(b);
        }
        row.appendChild(acts);
      }
      box.appendChild(row);
    }
  }

  function updateInlineSummary(summary) {
    const rep = $('#pitchReport'), flagBtn = $('#pitchFlagWeak');
    if (!rep) return;
    if (!summary) {
      rep.textContent = '尚无有效演唱记录，请先跟唱一段再查看';
      if (flagBtn) flagBtn.hidden = true;
      return;
    }
    P.weakBars = summary.weakBars;
    P.worstBar = summary.worstBar;
    if (summary.weakBars.length) {
      const label = summary.weakBars.slice(0, 6).map(b => b + 1).join('、') + (summary.weakBars.length > 6 ? '…' : '');
      rep.textContent = '已测命中 ' + summary.pct + '%（' + summary.hit + '/' + summary.total + ' 音）· 薄弱小节：第 ' + label + ' 小节';
      if (flagBtn) flagBtn.hidden = false;
    } else {
      rep.textContent = '已测命中 ' + summary.hit + '/' + summary.total + '，应唱 ' + summary.expected + ' 音';
      if (flagBtn) flagBtn.hidden = true;
    }
  }

  function closeReportModal() {
    const mask = $('#prMask'), dlg = $('#prDialog');
    if (mask) mask.classList.remove('open');
    if (dlg) { dlg.classList.remove('open'); window.practiceDialog(dlg,false); }
  }

  function renderRingSvg(svg, pct) {
    svg.replaceChildren();
    const r = 34, cx = 44, cy = 44, circ = 2 * Math.PI * r;
    const tone = pct >= 75 ? 'var(--ok)' : (pct >= 55 ? '#b7791f' : 'var(--stamp)');
    const add = (tag, attrs, text) => {
      const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      if (text != null) el.textContent = text;
      svg.appendChild(el);
    };
    add('circle', { cx, cy, r, fill: 'none', stroke: '#e8dfcc', 'stroke-width': 7 });
    add('circle', {
      cx, cy, r, fill: 'none', stroke: tone, 'stroke-width': 7, 'stroke-linecap': 'round',
      'stroke-dasharray': circ.toFixed(1),
      'stroke-dashoffset': (circ * (1 - pct / 100)).toFixed(1),
      transform: 'rotate(-90 ' + cx + ' ' + cy + ')',
    });
    add('text', { x: cx, y: cy + 5, 'text-anchor': 'middle', class: 'pr-ring-num', fill: tone }, pct + '%');
  }

  function renderCurveSvg(svg, notes) {
    svg.replaceChildren();
    const W = 500, H = 148, padL = 36, padR = 14, padT = 16, padB = 24;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const limit = Math.max(75, ...notes.map(n=>Math.ceil(Math.abs(n.cents)/50)*50));
    const yOfCents = c => padT + (limit-c)/(2*limit)*plotH;
    const span = P.scope.length || notes.length;
    const xOfIdx = i => span <= 1 ? padL + plotW / 2 :
      padL + (notes[i].index - (P.scope[0]?.index || 0)) * plotW / (span - 1);
    const add = (tag, attrs, text, parent = svg) => {
      const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      if (text != null) el.textContent = text;
      parent.appendChild(el);
      return el;
    };

    const yHi = yOfCents(60), yLo = yOfCents(-60), yZero = yOfCents(0);
    add('rect', { x: padL, y: yHi, width: plotW, height: yLo - yHi, fill: 'rgba(67,102,76,.12)', rx: 3 });
    const tick = limit===75 ? 60 : limit;
    for (const [val, lbl] of [[tick, '+'+tick+'¢'], [0, '0¢'], [-tick, '-'+tick+'¢']]) {
      const y = yOfCents(val);
      add('line', {
        x1: padL, x2: W - padR, y1: y, y2: y,
        stroke: val === 0 ? 'rgba(67,102,76,.55)' : 'rgba(138,129,117,.25)',
        'stroke-dasharray': val === 0 ? '4 3' : '2 4',
      });
      add('text', { x: padL - 5, y: y + 3, 'text-anchor': 'end', class: 'pr-axis' }, lbl);
    }

    // 小节分隔线
    let prevBar = -1;
    notes.forEach((n, i) => {
      if (n.bar !== prevBar) {
        const x = xOfIdx(i);
        if (prevBar !== -1) {
          add('line', { x1: x, x2: x, y1: padT, y2: H - padB, stroke: 'rgba(138,129,117,.2)', 'stroke-dasharray': '2 3' });
        }
        add('text', { x, y: H - 6, 'text-anchor': 'middle', class: 'pr-axis' }, String(n.bar + 1));
        prevBar = n.bar;
      }
    });

    for (let i = 1; i < notes.length; i++) {
      if (notes[i].index !== notes[i - 1].index + 1) continue;
      add('line', {x1:xOfIdx(i-1), x2:xOfIdx(i), y1:yOfCents(notes[i-1].cents),
        y2:yOfCents(notes[i].cents), stroke:'rgba(43,43,43,.38)', 'stroke-width':1.6});
    }

    // 音符散点（点击可直跳对应音符）
    notes.forEach((n, i) => {
      const x = xOfIdx(i), y = yOfCents(n.cents);
      const color = n.ok ? 'var(--ok)' : 'var(--stamp)';
      const dot = add('circle', {
        cx: x, cy: y, r: notes.length > 35 ? 3.8 : 4.8,
        fill: color, stroke: '#fffdf7', 'stroke-width': 1.5, class: 'pr-dot',
      });
      const sign = n.cents > 0 ? '+' : '';
      const label = '第 ' + (n.bar + 1) + ' 小节 · ' + n.name + ' · ' + sign + n.cents + '¢（点击定位）';
      add('title', {}, label, dot);
      dot.setAttribute('role','button');
      dot.setAttribute('tabindex','0');
      dot.setAttribute('aria-label',label);
      dot.addEventListener('keydown',e=>{
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        dot.dispatchEvent(new MouseEvent('click'));
      });
      dot.addEventListener('click', () => {
        closeReportModal();
        if (window.SMF?.seekBeat) window.SMF.seekBeat(n.s);
      });
    });
  }

  function renderHeatmap(grid, summary) {
    grid.replaceChildren();
    const info = window.SMF?.pieceInfo?.();
    const totalBars = info ? info.bars : Math.max(1, ...summary.notes.map(n => n.bar + 1));
    const bpb = info ? info.bpb : 2;
    for (let b = 0; b < totalBars; b++) {
      const expected = P.scope.filter(n=>n.bar===b).length;
      if (!expected) continue;
      const item = summary.byBar.get(b);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pr-bar-tile';
      let cls = 'idle', sub = '未测', tip = '第 ' + (b + 1) + ' 小节（未测）· 点击跳转';
      if (item) {
        if (item.miss === 0 && item.notes.length < expected) {
          sub = '已测 ' + item.notes.length + '/' + expected;
          tip = '第 ' + (b+1) + ' 小节 · ' + sub;
        } else if (item.miss === 0) {
          cls = 'ok';
          sub = '准';
          tip = '第 ' + (b + 1) + ' 小节 · 全部命中 · 点击跳转';
        } else {
          const wc = item.worstCents;
          const sign = wc > 0 ? '+' : '';
          if (Math.abs(wc) >= 115) {
            cls = 'bad';
            sub = '偏差较大';
            tip = '第 ' + (b + 1) + ' 小节 · 最偏 ' + sign + wc + '¢· 点击跳转';
          } else {
            cls = Math.abs(wc) > 75 ? 'bad' : 'warn';
            sub = sign + wc + '¢';
            tip = '第 ' + (b + 1) + ' 小节 · 最偏 ' + sign + wc + '¢ · 点击跳转';
          }
        }
      }
      if(summary.rhythmBars.has(b)){
        if(cls!=='bad')cls='warn';
        sub='节奏';
        tip+=' · '+summary.rhythmBars.get(b);
      }
      btn.dataset.state = cls;
      btn.innerHTML = '<b>' + (b + 1) + '</b><em>' + sub + '</em>';
      btn.title = tip;
      btn.addEventListener('click', () => {
        closeReportModal();
        if (window.SMF?.seekBeat) window.SMF.seekBeat(b * bpb);
      });
      grid.appendChild(btn);
    }
  }

  function renderGrade(summary, info) {
    const { grade: g, timing, captureOk, captureReason, topWeakBars } = summary;
    const box = $('#prBreakdown'), topBox = $('#prTopWeak'), warn = $('#prCaptureWarn');
    box.replaceChildren();
    if (topBox) topBox.replaceChildren();
    if (warn) {
      warn.hidden = captureOk !== false;
      if (!captureOk && $('#prCaptureText')) $('#prCaptureText').textContent = captureReason;
    }
    if (!captureOk || !g) {
      $('#prScore').textContent = '—';
      $('#prLevel').textContent = '收音异常 · 暂不出可排名总分';
      $('#prDetail').textContent = '请检查设备环境后重新模考。';
      return;
    }
    $('#prScore').textContent = g.score;
    const part = (label, score, max) => {
      const row = document.createElement('div');
      row.className = 'part';
      const meter = document.createElement('i'), num = document.createElement('strong');
      meter.style.setProperty('--pct', Math.min(100, 100 * score / max) + '%');
      num.textContent = score + ' / ' + max;
      row.append(label, meter, num);
      box.appendChild(row);
    };
    if (!timing) {
      $('#prLevel').textContent = '音准专项 · 不评节奏和完整性';
      $('#prDetail').textContent = '确认完成 ' + g.confirmed + '/' + P.scope.length + ' 音 · 按音准折算，不参与排行榜。';
      return;
    }
    const independent = P.wasMock;
    const level = g.score >= 95 ? (independent ? '非常熟练 · 核对唱名后换曲抽考' : '非常熟练 · 试试模考') :
      g.score >= 90 ? (independent ? '熟练 · 巩固薄弱小节' : '熟练 · 可尝试模考') :
      g.score >= 80 ? '基本掌握 · 复习薄弱小节' : g.score >= 70 ? '尚需巩固 · 单练音程和节奏' :
      g.score >= 60 ? '初步掌握 · 放慢速度跟唱' : '建议从逐音练习开始';
    const full = isFullPiece(info);
    $('#prLevel').textContent = !full ? '片段练习 · 仅评价选区' :
      g.confirmed * 5 < 4 * P.scope.length ? '确认完成音数不足 80% · 仅本地练习参考' :
      P.usedGuide ? '练习 · 辅助练习不上榜' : level;
    part('旋律', g.display.melody, 70);
    part('节奏', g.display.rhythm, 20);
    part('完整性', g.display.completeness, 10);
    const speedPct = Math.round(100 * info.curBpm / info.bpm / (g.scale || 1));
    $('#prDetail').textContent = '确认完成 ' + g.confirmed + '/' + P.scope.length + ' 音 · ' +
      (Math.abs((g.scale || 1) - 1) < .005 ? '设定速度 ' : '估计速度 ') + speedPct + '% · ' +
      (g.reachedEnd ? '唱至末音' : '末音未唱足') +
      (summary.keyChanged ? ' · 中途调高变化' : '') +
      (g.breaks ? ' · 额外停顿 ' + g.breaks + ' 次' : '') +
      (g.extraAttacks ? ' · 多唱 ' + g.extraAttacks + ' 音' : '');
    if (topBox && topWeakBars?.length) {
      for (const item of topWeakBars) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = '重练第 ' + (item.bar + 1) + ' 小节 · ' + item.reason;
        b.addEventListener('click', () => {
          closeReportModal();
          window.SMF?.loopBar?.(item.bar);
        });
        topBox.appendChild(b);
      }
    }
  }

  function openReportModal(summary, ticket) {
    const dlg = $('#prDialog');
    if (!dlg) return;
    const info = window.SMF?.pieceInfo?.();
    $('#prAgain').textContent = P.wasMock ? '再次模考' : '开麦再唱一遍';
    const titleEl = $('#prTitle');
    if (titleEl) titleEl.textContent = info ? ('视唱练习报告 · ' + info.no + ' ' + info.title) : '视唱练习报告';
    const emptyEl = $('#prEmpty'), contentEl = $('#prContent');
    if (!summary) {
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.textContent = relative()
          ? '还不能判断旋律。请开麦后按播放或跟弹，用唱名连续唱至少两个音，建议唱完一句。'
          : '尚无有效记录。请开麦后按播放或跟弹，稳定唱出目标音。';
      }
      if (contentEl) contentEl.hidden = true;
    } else {
      if (emptyEl) emptyEl.hidden = true;
      if (contentEl) contentEl.hidden = false;
      const { cents, timing, grade } = summary;
      renderGrade(summary, info);
      if (window.RankBoard) {
        window.RankBoard.report(ticket, info, cents, grade, timing, {
          extraAttacks: summary.extraAttacks || 0,
          isMock: P.wasMock,
          rate: P.wasMockRate,
          captureOk: summary.captureOk !== false,
          captureReason: summary.captureReason || '',
          full: isFullPiece(info)
        });
      } else {
        $('#prRank').hidden = true;
        $('#rankForm').hidden = true;
        $('#rankEligibility').textContent = '排行榜组件未加载，仍可查看本地评分。';
      }
      if (!summary.notes.length) {
        $('#prRing').replaceChildren();
        $('#prHitSub').textContent = '0 / ' + summary.expected + ' 音';
        $('#prIntervals').textContent = '';
        $('#prCoverage').textContent = summary.captureReason || '收音数据不足';
        $('#prBiasVal').textContent = '—';
        $('#prBiasSub').textContent = '—';
        $('#prWeakVal').textContent = '—';
        $('#prWeakSub').textContent = '—';
        $('#prCurve').replaceChildren();
        $('#prHeatmap').replaceChildren();
        $('#prAdvice').replaceChildren();
        if ($('#prFlagBtn')) $('#prFlagBtn').hidden = true;
        if ($('#prLoopWorst')) $('#prLoopWorst').hidden = true;
        revealReport();
        return;
      }
      renderRingSvg($('#prRing'), summary.pct);
      $('#prHitSub').textContent = summary.hit + '/' + summary.total + ' 已测命中';
      const { total, expected, hit } = summary;
      const last = P.history;
      const pairs = summary.intervals;
      const tuning = relative() ? '自由起调（' + shiftLabel(summary.offset) + '）' :
        P.tuning === 'octave' ? '原调 · 忽略八度' : '原调 · 严格八度';
      $('#prIntervals').textContent = relative()
        ? (pairs.length ? '相邻音程命中 ' + pairs.filter(i => i.ok).length + '/' + pairs.length +
           ' · 按相邻两音的音高变化判断，未测处不连算。' : '还没有连续测到的相邻音。')
        : '';
      const practice = P.mode === '逐音练习' ? '逐音练习（按首次稳定发声评分）' : P.mode;
      const label = P.wasMock
        ? (Math.abs(P.wasMockRate - 1) <= .005 ? '模考（原速）' : '模考（' + Math.round(P.wasMockRate * 100) + '%）')
        : P.usedGuide ? '练习' : practice;
      $('#prCoverage').textContent = tuning + ' · ' + label + ' · 应唱 ' + expected + ' 音 · 确认完成 ' + total + '/' + expected +
        '（' + Math.round(total * 100 / expected) + '%） · 未确认 ' + (expected - total) +
        ' 音 · 音准命中 ' + hit + '/' + expected + '（' + Math.round(hit * 100 / expected) + '%）' +
        (last && last.tuning === P.tuning && last.no === P.lastPieceNo ? ' · 上轮命中 ' + last.hit + '/' + last.expected : '');
      $('#prBiasVal').textContent = summary.avgAbs + '¢';
      $('#prBiasSub').textContent = '偏差中位数 ' + (summary.medianBias>0 ? '+' : '') + summary.medianBias + '¢';
      $('#prWeakVal').textContent = summary.weakBars.length ? (summary.weakBars.length + ' 个小节') : '已测音无超差';
      $('#prWeakSub').textContent = summary.weakBars.length
        ? ('第 ' + summary.weakBars.slice(0, 5).map(b => b + 1).join('、') + ' 小节')
        : '仅供练习参考';
      renderCurveSvg($('#prCurve'), summary.notes);
      renderHeatmap($('#prHeatmap'), summary);
      renderAdvice($('#prAdvice'), summary, info);
      const flagBtn = $('#prFlagBtn'), loopBtn = $('#prLoopWorst');
      if (flagBtn) {
        flagBtn.hidden = summary.weakBars.length === 0;
        flagBtn.textContent = '一键标为易错（' + summary.weakBars.length + '）';
      }
      if (loopBtn) {
        loopBtn.hidden = summary.worstBar == null;
        if (summary.worstBar != null) loopBtn.textContent = '循环重练第 ' + (summary.worstBar + 1) + ' 小节';
      }
    }
    revealReport();
  }

  function revealReport() {
    const mask = $('#prMask'), dlg = $('#prDialog');
    dlg.scrollTop=0;
    if (mask) mask.classList.add('open');
    dlg.classList.add('open');
    window.practiceDialog(dlg,true);
  }

  async function showReport(openModal = true, completed = false) {
    if (openModal && P.completed) {
      window.RankBoard?.reopen?.();
      window.SMF?.pause?.();
      revealReport();
      return;
    }
    if (openModal && assessing() && !completed &&
        !confirm('提前查看报告会退出本次模考，只保留本地练习分。确定结束吗？')) return;
    let ticket = null;
    if (openModal && completed && P.mock) {
      if (!P.ticket && P.ticketPromise) {
        try {
          ticket = await Promise.race([P.ticketPromise, new Promise(r => setTimeout(() => r(null), 1200))]);
        } catch { ticket = null; }
      } else {
        ticket = P.ticket;
      }
    }
    const summary = computeSummary();
    updateInlineSummary(summary);
    if (openModal) {
      const wasMock = P.mock && completed;
      const wasMockRate = P.mockRate;
      P.wasMock = wasMock;
      P.wasMockRate = wasMockRate;
      P.mock = false;
      P.completed = wasMock && !!summary && summary.captureOk !== false;
      P.ticket = null;
      P.ticketPromise = null;
      window.SMF?.pause?.();
      stop(true);
      openReportModal(summary, wasMock ? ticket : null);
    }
  }

  function updateLevel(rms) {
    const fill = $('#pitchLevelFill');
    if (!fill) return;
    const pct = rms <= 0.0005 ? 0 : Math.min(100, Math.max(4, Math.round((Math.log10(rms * 250 + 1) / Math.log10(26)) * 100)));
    fill.style.width = pct + '%';
  }

  function updateGauge(cents, sungText, targetText, state) {
    const needle = $('#pitchNeedle'), sung = $('#pitchSung'), tgt = $('#pitchTarget'), st = $('#pitchState');
    if (sung) sung.textContent = sungText;
    if (tgt) tgt.textContent = targetText;
    if (st) {
      st.textContent = state === 'ok' ? '准' : state === 'low' ? '偏低 ↑' : state === 'high' ? '偏高 ↓' : P.active ? '聆听中' : P.pending ? '连接中' : '已关闭';
      st.dataset.state = state;
    }
    if (needle) {
      if (typeof cents === 'number') {
        const clamped = Math.max(-75, Math.min(75, cents));
        needle.style.left = (50 + (clamped / 75) * 50).toFixed(1) + '%';
        needle.dataset.state = state;
        needle.style.opacity = '1';
      } else {
        needle.style.left = '50%';
        needle.dataset.state = 'idle';
        needle.style.opacity = '.35';
      }
    }
  }

  async function refreshDevices(activeStream) {
    const sel = $('#pitchDev');
    if (!sel || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (P.stream !== activeStream) return;
      const inputs = devices.filter(d => d.kind === 'audioinput');
      const activeId = activeStream?.getAudioTracks?.()[0]?.getSettings?.()?.deviceId || P.deviceId;
      sel.replaceChildren();
      if (!inputs.length) {
        sel.hidden = true;
        return;
      }
      inputs.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || ('麦克风 ' + (idx + 1));
        if (d.deviceId === activeId) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.hidden = inputs.length <= 1;
    } catch {}
  }

  function readTimeDomain(analyser, outFloat) {
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      analyser.getFloatTimeDomainData(outFloat);
      return;
    }
    if (!P.byteBuf || P.byteBuf.length !== outFloat.length) {
      P.byteBuf = new Uint8Array(outFloat.length);
    }
    analyser.getByteTimeDomainData(P.byteBuf);
    for (let i = 0; i < outFloat.length; i++) {
      outFloat[i] = (P.byteBuf[i] - 128) / 128;
    }
  }

  function tick() {
    if (!P.active || !P.analyser) return;
    if (P.ctx && P.ctx.state === 'suspended') {
      P.ctx.resume().catch(() => {});
    }
    readTimeDomain(P.analyser, P.buf);
    const { rms, pitch: res } = yinDetect(P.buf, P.ctx.sampleRate);
    updateLevel(rms);

    const now = performance.now();
    const errEl = $('#pitchErr');
    const retryBtn = $('#pitchRetry');
    if (rms > 0.001) {
      P.everHeardSignal = true;
      P.lastSignalAt = now;
      if (errEl && !errEl.hidden && errEl.dataset.kind === 'no-signal') {
        errEl.hidden = true;
        errEl.textContent = '';
        if (retryBtn) retryBtn.hidden = true;
      }
    } else if (!P.everHeardSignal && now - P.startedAt > 3000 && errEl) {
      errEl.hidden = false;
      errEl.dataset.kind = 'no-signal';
      errEl.textContent = IS_MOBILE
        ? '已连上麦克风但暂未收到声音：请靠近手机麦克风唱出音高，或检查蓝牙耳机/系统静音'
        : '未检测到麦克风输入音量：请切换上方麦克风设备，或检查系统输入音量与隐私权限';
    }

    const smf = window.SMF;
    const range = smf?.pieceRange?.();
    if (range && range.no !== P.lastPieceNo) {
      P.lastPieceNo = range.no;
      beginRound();
    }
    const target = smf?.currentTargetNote?.() || null;
    const targetText = relative() ? (smf?.isWaitMode?.() ? '首音自定 · 按谱唱唱名' :
      guideEnabled() ? '定调后自动伴唱' : '按谱唱唱名 · 无旋律伴奏') :
      target ? ('目标 ' + target.name + '（' + midiName(target.p) + '）') : '自由校音';

    const beat = smf?.captureBeat?.();
    if (beat != null) {
      let energy = 0;
      const width = Math.min(P.buf.length, Math.round(P.ctx.sampleRate * .012));
      for (let i = P.buf.length - width; i < P.buf.length; i++) energy += P.buf[i] * P.buf[i];
      P.rhythm.sample(beat, res && res.clarity >= .72 ? res.midi : null, Math.sqrt(energy / width), smf.bpm(), res ? res.clarity : 0);
    }
    if (rms >= 0.0025 || (res && res.clarity >= .72)) P.lastVoiceAt = now;
    if (!res || res.clarity < .72) {
      P.melody.hold = null;
      P.melody.anchor = [];
      P.silentFrames++;
      if (P.silentFrames >= 3) {
        P.needRelease = null;
        P.recent.length = 0;
      }
      if (P.silentFrames > 10) {
        P.recent.length = 0;
        const msg = errEl?.dataset.kind==='no-signal' && !errEl.hidden ? '未收到声音，请检查麦克风' :
          rms >= 0.0025 ? '有声音，请稳定唱出元音…' : guide();
        updateGauge(null, msg, targetText, 'idle');
      }
      if (P.active) P.raf = requestAnimationFrame(tick);
      return;
    }
    P.silentFrames = 0;

    P.recent.push(res.midi);
    if (P.recent.length > 3) P.recent.shift();
    const smoothMidi = median(P.recent);
    const wait = smf?.isWaitMode?.();
    const matched = smf?.scoringTarget?.();
    const melody = P.melody;
    const ref = matched || (!relative() && !smf?.isPlaying?.() ? target : null);
    const raw = Math.round((smoothMidi - (ref?.p ?? Math.round(smoothMidi))) * 100);
    if (matched) {
      if (wait) {
        melody.anchorWait(matched.index, raw, now);
        if (P.needRelease !== null && Math.abs(melody.error(100*(smoothMidi-P.needRelease))) > 60) {
          P.needRelease = null;
        }
      }
      const tuning = melody.offset === null;
      if (!wait) melody.record(matched,raw);
      if (tuning && melody.offset!==null) syncGuide();
    }

    if(assessing()){
      P.raf=requestAnimationFrame(tick);
      return;
    }
    const cents = ref ? melody.error(raw) : relative() ? null : raw;
    if (cents === null) {
      updateGauge(null, matched ? '正在定调，请继续唱…' : guide(),targetText,'idle');
    } else {
      const aligned = Math.round(smoothMidi - (melody.offset || 0)/100);
      const sol = smf?.solfaOf?.(aligned).name || midiName(aligned);
      const state = Math.abs(cents)<=60 ? 'ok' : cents<0 ? 'low' : 'high';
      const label = relative() ? '相对音高 ' + sol : '唱出 ' + sol + ' · ' + midiName(aligned);
      updateGauge(cents, label + ' ' + (cents>0?'+':'') + cents + '¢',
        relative() ? guide() : targetText, state);
    }

    if (wait && matched && P.needRelease === null) {
      const attempt = melody.waitAttempt(matched,raw,now);
      if (attempt === 'miss') smf.waitMiss(matched.index);
      if (attempt === 'hit' && now-P.lastAdvanceAt>280) {
        P.lastAdvanceAt = now;
        P.needRelease = matched.p;
        melody.hold = null;
        smf.inputNote(matched.p, {source:'mic'});
      }
    }

    if (P.active) P.raf = requestAnimationFrame(tick);
  }

  function getLegacyUserMedia() {
    return navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia || null;
  }

  function callGetUserMedia(constraints) {
    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      return navigator.mediaDevices.getUserMedia(constraints);
    }
    const legacy = getLegacyUserMedia();
    if (legacy) {
      return new Promise((resolve, reject) => legacy.call(navigator, constraints, resolve, reject));
    }
    const err = new Error('getUserMedia unavailable');
    err.name = 'UnsupportedError';
    return Promise.reject(err);
  }

  async function queryMicPermission() {
    try {
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        const res = await navigator.permissions.query({ name: 'microphone' });
        return res?.state || 'unknown';
      }
    } catch {}
    return 'unknown';
  }

  async function diagnoseMicError(err, stage) {
    const name = err?.name || 'UnknownError';
    if (stage === 'audio') {
      return '麦克风已授权，但音频通道初始化失败（' + name + '）：请断开蓝牙耳机或刷新页面后点「重试」';
    }
    if (window.isSecureContext === false) {
      return '当前为 HTTP 非加密页面，手机浏览器禁止调用麦克风；请使用 HTTPS 网址（或本机 localhost）打开';
    }
    if (name === 'UnsupportedError') {
      if (IS_IN_APP) {
        return '微信/QQ 等内置浏览器限制麦克风调用，请点右上角「⋯」在 Safari / Chrome 等系统浏览器中打开';
      }
      return '当前浏览器不支持网页麦克风接口，请换用 Safari、Chrome 或 Edge 打开';
    }
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      const perm = await queryMicPermission();
      if (IS_IN_APP) {
        return '内置浏览器拦截了麦克风（' + name + '）：请点右上角「⋯」选择「在浏览器中打开」（Safari / Chrome）';
      }
      if (perm === 'granted') {
        return '网站麦克风已允许，但被手机系统拦截（' + name + '）：请检查手机「系统设置 → 应用权限 → 当前浏览器 → 麦克风」，或关闭通话/录屏/语音助手后点「重试」';
      }
      if (IS_MOBILE) {
        return '麦克风权限被拒绝（' + name + '）：请同时确认 ① 地址栏左侧网站设置已允许麦克风 ② 手机系统设置已对本浏览器开启麦克风权限，然后点「重试」';
      }
      return '未获取麦克风权限（' + name + '）：请点击浏览器地址栏左侧图标允许本站麦克风，然后点「重试」';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '未检测到可用麦克风（' + name + '）：若连接了蓝牙耳机请尝试重连或断开，确认系统麦克风未被禁用后点「重试」';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      return '麦克风被其他应用/通话/录屏占用或音频切换失败（' + name + '）：请关闭其他录音应用后点「重试」';
    }
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return '当前麦克风设备参数不兼容（' + name + '）：请切换默认麦克风或断开外接设备后点「重试」';
    }
    return '无法启动麦克风（' + name + '）：请检查浏览器与手机系统的麦克风权限后点「重试」';
  }

  function showMicError(msg, canRetry = true) {
    const bar = $('#pitchBar'), errEl = $('#pitchErr'), retryBtn = $('#pitchRetry');
    if (bar) { bar.hidden = false; bar.classList.add('has-error'); }
    if (errEl) {
      errEl.hidden = false;
      errEl.dataset.kind = 'error';
      errEl.textContent = msg;
    }
    if (retryBtn) retryBtn.hidden = !canRetry;
  }

  async function start(selectedDeviceId) {
    stop(true);
    window.SMF?.pause?.();
    const generation = P.generation;
    P.pending = true;
    const stale = () => generation !== P.generation;
    const fail = async (err, stage, retry=true) => {
      const message = await diagnoseMicError(err, stage);
      if (stale()) return;
      P.pending = false;
      showMicError(message, retry);
    };
    const bar = $('#pitchBar'), btn = $('#micBtn'), errEl = $('#pitchErr'), retryBtn = $('#pitchRetry');
    bar?.classList.remove('has-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; errEl.dataset.kind = ''; }
    if (retryBtn) retryBtn.hidden = true;

    if (window.isSecureContext === false) {
      await fail({ name: 'SecurityError' }, 'mic', false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia && !getLegacyUserMedia()) {
      await fail({ name: 'UnsupportedError' }, 'mic', false);
      return;
    }

    // 同步在用户点击手势内预热共享 AudioContext（避免 iOS/移动端异步后丢失手势激活或创建双上下文冲突）
    let sharedCtx;
    try { sharedCtx = window.SMF?.ensure?.(); }
    catch (err) { return fail(err,'audio'); }
    if (bar) bar.hidden = false;
    updateGauge(null,'等待授权，可点击关闭取消','仅在本机处理','idle');

    const devId = typeof selectedDeviceId === 'string' ? selectedDeviceId : P.deviceId;
    const primaryAudio = IS_MOBILE
      ? (devId ? { deviceId: { ideal: devId } } : true)
      : {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
          ...(devId ? { deviceId: { ideal: devId } } : {}),
        };

    let stream = null;
    try {
      try {
        stream = await callGetUserMedia({ audio: primaryAudio });
      } catch (e) {
        const deny = e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError' || e?.name === 'SecurityError';
        if (stale()) return;
        if (deny || primaryAudio === true) throw e;
        stream = await callGetUserMedia({ audio: true });
      }
    } catch (err) {
      if (stale()) return;
      if (btn) btn.setAttribute('aria-pressed', 'false');
      if ($('#mMicBtn')) $('#mMicBtn').setAttribute('aria-pressed', 'false');
      await fail(err, 'mic');
      return;
    }

    if (stale()) { stream.getTracks().forEach(t=>t.stop()); return; }
    P.stream = stream;
    // 移动端先以最兼容参数拿到音轨，再温和尝试关闭降噪（失败不影响正常收音）
    const track = stream.getAudioTracks?.()[0];
    if (IS_MOBILE && track && typeof track.applyConstraints === 'function') {
      track.applyConstraints({ noiseSuppression: false, autoGainControl: true }).catch(() => {});
    }

    let ctx = null;
    let ownsCtx = false;
    let source = null;
    let analyser = null;
    let silentGain = null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;

    try {
      if (sharedCtx && sharedCtx.state !== 'closed') {
        try {
          source = sharedCtx.createMediaStreamSource(stream);
          ctx = sharedCtx;
          ownsCtx = false;
        } catch {
          source = null;
        }
      }
      if (!source) {
        if (!AudioCtx) throw Object.assign(new Error('AudioContext unavailable'), { name: 'NotSupportedError' });
        ctx = new AudioCtx();
        ownsCtx = true;
        source = ctx.createMediaStreamSource(stream);
      }
      await ctx.resume();
      if (stale()) throw new Error('cancelled');

      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      // 经由 0 增益静音节点连到 destination，确保 iOS Safari / 移动端 WebKit 持续拉取音频帧且无扬声器啸叫
      silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silentGain);
      silentGain.connect(ctx.destination);
    } catch (err) {
      try { stream.getTracks().forEach(t => t.stop()); } catch {}
      if (source) { try { source.disconnect(); } catch {} }
      if (analyser) { try { analyser.disconnect(); } catch {} }
      if (silentGain) { try { silentGain.disconnect(); } catch {} }
      if (ownsCtx && ctx) { try { ctx.close(); } catch {} }
      if (stale()) return;
      P.stream = null;
      if (btn) btn.setAttribute('aria-pressed', 'false');
      await fail(err, 'audio');
      return;
    }

    if (track) {
      track.onended = () => {
        if (stale() || !P.active) return;
        P.rhythm.interrupted = true;
        stop(true);
        showMicError('麦克风连接已中断（可能因来电、切后台或蓝牙切换），请点「重试」继续', true);
      };
    }

    P.stream = stream;
    P.ctx = ctx;
    P.ownsCtx = ownsCtx;
    P.source = source;
    P.analyser = analyser;
    P.silentGain = silentGain;
    P.buf = new Float32Array(analyser.fftSize);
    P.byteBuf = null;
    P.pending = false;
    P.active = true;
    P.recent.length = 0;
    P.startedAt = performance.now();
    P.everHeardSignal = false;
    P.silentFrames = 0;
    beginRound();

    if (bar) bar.hidden = false;
    if (btn) btn.setAttribute('aria-pressed', 'true');
    if ($('#mMicBtn')) $('#mMicBtn').setAttribute('aria-pressed', 'true');
    updateLevel(0);
    updateGauge(null, guide(), guideEnabled() ? '请戴耳机' : '准备就绪', 'idle');
    void refreshDevices(stream);
    if (P.active) P.raf = requestAnimationFrame(tick);
  }

  function stop(keepBarOpen = false) {
    if (P.active) window.SMF?.pause?.();
    interruptRank();
    P.interrupted = false;
    syncGuide();
    P.generation++;
    P.pending = false;
    P.active = false;
    window.SMF?.refreshWaitLabel?.();
    updateGauge(null,'已停止收音','','idle');
    cancelAnimationFrame(P.raf);
    if (P.source) { try { P.source.disconnect(); } catch {} P.source = null; }
    if (P.analyser) { try { P.analyser.disconnect(); } catch {} P.analyser = null; }
    if (P.silentGain) { try { P.silentGain.disconnect(); } catch {} P.silentGain = null; }
    if (P.stream) {
      try {
        P.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
      } catch {}
      P.stream = null;
    }
    if (P.ctx) {
      if (P.ownsCtx) { try { P.ctx.close(); } catch {} }
      P.ctx = null;
      P.ownsCtx = false;
    }
    updateLevel(0);
    const bar = $('#pitchBar'), btn = $('#micBtn');
    if (bar && !keepBarOpen) bar.hidden = true;
    if (btn) btn.setAttribute('aria-pressed', 'false');
    if ($('#mMicBtn')) $('#mMicBtn').setAttribute('aria-pressed', 'false');
  }

  function init() {
    const btn = $('#micBtn');
    btn.disabled = $('#mMicBtn').disabled = false;
    if (btn) btn.addEventListener('click', () => {
      if (P.active || P.pending) stop(false);
      else {
        P.panel = window.SMF?.isWaitMode?.() ? 'practice' : 'mock';
        start();
      }
    });
    $('#tabMock')?.addEventListener('click', () => setPanel('mock'));
    $('#tabGuide')?.addEventListener('click', () => setPanel('practice'));
    const mock = $('#mockStart');
    if (mock) {
      mock.disabled = false;
      mock.addEventListener('click', async () => {
        mock.disabled = true;
        try { await startMock(Number($('#mockSpeed').value)); }
        catch { showMicError('无法开始模考，请检查麦克风和音频设置后重试。'); }
        finally { mock.disabled = false; }
      });
    }
    $('#prRetest')?.addEventListener('click', () => {
      closeReportModal();
      $('#mockStart')?.click();
    });
    const closeBtn = $('#pitchClose');
    if (closeBtn) closeBtn.addEventListener('click', () => stop(false));
    const retryBtn = $('#pitchRetry');
    if (retryBtn) retryBtn.addEventListener('click', () => start());
    const devSel = $('#pitchDev');
    if (devSel) {
      devSel.addEventListener('change', () => {
        P.deviceId = devSel.value;
        if (P.active || P.pending) start(P.deviceId);
      });
    }
    $('#pitchGuide').addEventListener('click', () => {
      if (!guideAllowed()) return;
      P.accompany = !P.accompany;
      if (P.active && P.accompany) P.usedGuide = true;
      syncGuide();
      if (P.active) {
        updateGauge(null,guide(),'','idle');
        window.SMF.refreshGuide();
      }
    });
    const mode = $('#pitchMode');
    mode?.addEventListener('change', () => {
      window.SMF?.pause?.();
      P.tuning = mode.value;
      beginRound();
      $('#pitchRefBtn').hidden = relative();
    });
    const repBtn = $('#pitchReportBtn');
    if (repBtn) repBtn.addEventListener('click', () => showReport(true));
    const refBtn = $('#pitchRefBtn');
    if (refBtn) {
      refBtn.addEventListener('click', () => {
        const smf = window.SMF;
        if (!smf) return;
        const t = smf.currentTargetNote?.();
        const midi = t ? t.p : (60 + (smf.doPc ? smf.doPc() : 0));
        if (smf.playMidi) smf.playMidi(midi, 0.9, 'piano').catch(() => {});
        else if (smf.note) smf.note(midi, 0.9).catch(() => {});
      });
    }
    const flagBtn = $('#pitchFlagWeak');
    if (flagBtn) {
      flagBtn.addEventListener('click', () => {
        if (P.weakBars.length && window.SMF?.flagBars) {
          window.SMF.flagBars(P.weakBars);
          flagBtn.textContent = '已标为易错 ✓';
          setTimeout(() => { flagBtn.textContent = '一键标为易错'; }, 1500);
        }
      });
    }
    $('#prAgain')?.addEventListener('click', async () => {
      closeReportModal();
      if (P.wasMock) {
        if ($('#mockSpeed')) $('#mockSpeed').value = String(P.wasMockRate);
        return $('#mockStart')?.click();
      }
      await start();
      if (P.active) window.SMF?.restartTake();
    });
    if ($('#prClose')) $('#prClose').addEventListener('click', closeReportModal);
    if ($('#prMask')) $('#prMask').addEventListener('click', closeReportModal);
    if ($('#prFlagBtn')) {
      $('#prFlagBtn').addEventListener('click', () => {
        if (P.weakBars.length && window.SMF?.flagBars) {
          window.SMF.flagBars(P.weakBars);
          $('#prFlagBtn').textContent = '已标为易错 ✓';
        }
      });
    }
    if ($('#prLoopWorst')) {
      $('#prLoopWorst').addEventListener('click', () => {
        if (P.worstBar != null && window.SMF?.loopBar) {
          closeReportModal();
          window.SMF.loopBar(P.worstBar);
        }
      });
    }
    window.addEventListener('keydown', e => {
      if (e.code === 'Escape' && $('#prDialog')?.classList.contains('open')) closeReportModal();
    });
    if (window.SMF?.onPlaybackEnd) {
      window.SMF.onPlaybackEnd(() => {
        if (P.active) showReport(true,true);
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.addEventListener('pagehide', () => stop());
  document.addEventListener('visibilitychange', () => { if (document.hidden && (P.active || P.pending)) stop(); });
  async function startMock(rate = 1) {
    const smf = window.SMF;
    P.panel = 'mock';
    P.accompany = false;
    P.tuning = 'relative';
    if ($('#pitchMode')) $('#pitchMode').value = P.tuning;
    if ($('#pitchRefBtn')) $('#pitchRefBtn').hidden = true;
    const piece = smf.pieceInfo().no;
    if (!P.active) {
      await start();
    } else {
      beginRound();
    }
    const generation = P.generation;
    if (!P.active) return false;
    try {
      if (piece !== smf.pieceInfo().no) { stop(false); return false; }
      smf.prepareRank(rate);
      P.interrupted = false;
      P.mock = true;
      P.mockRate = rate;
      P.ticket = null;
      P.ticketPromise = null;
      P.lastVoiceAt = performance.now();
      if (Math.abs(rate - 1) <= .005 && window.RankBoard?.requestTicket) {
        P.ticketPromise = window.RankBoard.requestTicket(piece).then(info => {
          if (P.generation === generation && P.mock) P.ticket = info;
          return info;
        }).catch(() => null);
      }
      syncGuide();
      await smf.playRank();
      return assessing();
    } catch (error) {
      if (P.generation === generation) stop(false);
      throw error;
    }
  }

  window.PitchMeter = {
    beginRound, guideEnabled, interruptRank, startMock, challenge: (_, rate = 1) => startMock(rate),
    setPanel, syncGuide,
    assessing, ranking: () => P.mock && Math.abs(P.mockRate - 1) <= .005,
    tailSilent: () => performance.now() - P.lastVoiceAt >= 420,
    guideShift: () => guideEnabled() && P.melody.offset !== null ? P.melody.offset / 100 : null,
    freeKey: () => P.active && relative(), isActive: () => P.active,
    start, stop, yinDetect, showReport, buildAdvice
  };
})();
