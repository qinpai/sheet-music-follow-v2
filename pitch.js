/* 纯前端本地麦克风视唱音准自检（YIN 基频检测 + 可视化音准报告，零上传） */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const $ = s => document.querySelector(s);

  const P = {
    active: false,
    ignoreOctave: true,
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
    noteStats: new Map(), // noteIndex -> { index, bar, s, p, name, samples: number[] }
    lastPieceNo: null,
    holdStart: 0,
    holdTargetIdx: -1,
    lastAdvanceAt: 0,
    weakBars: [],
    worstBar: null,
    startedAt: 0,
    everHeardSignal: false,
    lastSignalAt: 0,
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
    P.noteStats.clear();
    P.weakBars = [];
    P.worstBar = null;
    const rep = $('#pitchReport'), flagBtn = $('#pitchFlagWeak');
    if (rep) rep.textContent = '';
    if (flagBtn) flagBtn.hidden = true;
  }

  function centsDiff(sungMidi, targetMidi, ignoreOctave) {
    let diff = sungMidi - targetMidi;
    if (ignoreOctave) {
      diff = ((diff % 12) + 12) % 12;
      if (diff > 6) diff -= 12;
    }
    return Math.round(diff * 100);
  }

  function steadyCents(samples) {
    // 过滤起音辅音滑音与换音过渡帧：取最靠近基准的稳定 45% 帧求中位数
    const sorted = samples.slice().sort((a, b) => Math.abs(a) - Math.abs(b));
    const keep = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.45)));
    return Math.round(median(keep));
  }

  function computeSummary() {
    const notes = [...P.noteStats.values()]
      .filter(v => v.samples.length >= 1)
      .sort((a, b) => a.index - b.index)
      .map(v => {
        const med = steadyCents(v.samples);
        return { ...v, cents: med, ok: Math.abs(med) <= 60 };
      });
    if (!notes.length) return null;
    const hit = notes.filter(n => n.ok).length;
    const pct = Math.round((hit / notes.length) * 100);
    const avgAbs = Math.round(notes.reduce((s, n) => s + Math.abs(n.cents), 0) / notes.length);
    const avgSigned = Math.round(notes.reduce((s, n) => s + n.cents, 0) / notes.length);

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
    const barList = [...byBar.values()].map(b => {
      b.avgAbs = Math.round(b.absSum / b.notes.length);
      b.avgSigned = Math.round(b.signedSum / b.notes.length);
      return b;
    });
    const weakBars = barList.filter(b => b.miss > 0).map(b => b.bar).sort((a, b) => a - b);
    const worst = barList.filter(b => b.miss > 0).sort((a, b) => (b.miss - a.miss) || (Math.abs(b.worstCents) - Math.abs(a.worstCents)))[0] || null;
    return { notes, hit, total: notes.length, pct, avgAbs, avgSigned, byBar, weakBars, worstBar: worst ? worst.bar : null };
  }

  function buildAdvice(summary, info, allNotes) {
    const items = [];
    const smf = window.SMF;
    const fmtBars = arr => {
      const uniq = [...new Set(arr)].sort((a, b) => a - b);
      return uniq.slice(0, 4).map(b => b + 1).join('、') + (uniq.length > 4 ? '…' : '');
    };

    // 情况 1：样本过少（< 5 音）
    if (summary.total < 5) {
      items.push({
        kind: 'info', tag: '样本较少',
        text: '本次仅录到 ' + summary.total + ' 个音，参考度有限；建议连续跟唱至少 4 个小节再查看报告。',
      });
      return items;
    }

    const totalPieceNotes = info?.noteCount || summary.total;
    const coverage = summary.total / Math.max(1, totalPieceNotes);
    const totalBars = info?.bars || Math.max(1, ...summary.notes.map(n => n.bar + 1));
    const unmeasuredBarRatio = Math.max(0, totalBars - summary.byBar.size) / Math.max(1, totalBars);
    const bigErrNotes = summary.notes.filter(n => Math.abs(n.cents) >= 110);
    const bigErrRatio = bigErrNotes.length / summary.total;
    const missNotes = summary.notes.filter(n => !n.ok);
    const isSlow = info && info.curBpm <= Math.round(info.bpm * 0.82);

    // 情况 8：达标过关（宽松视唱标准：覆盖达标 + 整体稳 + 高命中）
    if (coverage >= 0.45 && summary.avgAbs < 45 && (summary.pct >= 80 || (summary.pct >= 75 && summary.weakBars.length === 0))) {
      if (info && info.curBpm < info.bpm - 2) {
        items.push({
          kind: 'ok', tag: '慢速达标',
          text: '当前 ' + info.curBpm + ' BPM 音准已达 ' + summary.pct + '%，非常稳！建议提速回原速（' + info.bpm + ' BPM）挑战。',
          action: { label: '恢复原速', run: () => { closeReportModal(); smf?.setSpeedRate?.(1); } },
        });
      } else if (info && info.mask !== 'exam') {
        items.push({
          kind: 'ok', tag: '原速过关',
          text: '原速音准已达 ' + summary.pct + '%！下一步可切「纯谱模考」盲唱验收，顺手将本曲标为已掌握。',
          action: { label: '切纯谱模考', run: () => { closeReportModal(); smf?.setMask?.('exam'); } },
          action2: { label: '标为已掌握', run: () => { smf?.markMastered?.(); } },
        });
      } else {
        items.push({
          kind: 'ok', tag: '模考过关',
          text: '纯谱原速命中 ' + summary.pct + '%，已达到考试水准！可以标为已掌握并练下一首。',
          action: { label: '标为已掌握', run: () => { smf?.markMastered?.(); closeReportModal(); } },
        });
      }
      return items;
    }

    // 情况 3：大量偏差 ≥ 110¢（节奏拖慢或相邻音唱错）
    if (bigErrRatio >= 0.35) {
      items.push({
        kind: 'err', tag: '节奏 / 错音',
        text: '有 ' + bigErrNotes.length + ' 个音偏差超 1 个半音（≥110¢），多半不是微跑调而是跟慢半拍或相邻音唱串；建议先开「跟弹」逐音核准音高。',
        action: { label: '开跟弹逐音练', run: () => { closeReportModal(); smf?.enterWait?.(); } },
      });
    }

    // 情况 2：漏采过多 / 音量偏轻
    if (coverage < 0.4 || unmeasuredBarRatio > 0.5) {
      items.push({
        kind: 'warn', tag: '录入偏少',
        text: '全曲 ' + totalPieceNotes + ' 音只录到 ' + summary.total + ' 音（' + Math.round(coverage * 100) + '%），可能是离麦偏远、声音偏轻或短音过快；建议戴耳机靠近麦并先慢练。',
        action: !isSlow ? { label: '切到 0.75× 慢练', run: () => { closeReportModal(); smf?.setSpeedRate?.(0.75); } } : null,
      });
    }

    // 情况 4：整体系统性偏低 / 偏高（排除被大量大错音主导的情况）
    if (bigErrRatio < 0.45 && Math.abs(summary.avgSigned) >= 28) {
      const sameDir = summary.notes.filter(n => (summary.avgSigned < 0 ? n.cents < 0 : n.cents > 0)).length;
      if (sameDir / summary.total >= 0.65) {
        if (summary.avgSigned < 0) {
          items.push({
            kind: 'warn', tag: '整体偏低',
            text: '整体声音略往下掉（平均 ' + summary.avgSigned + '¢），常见于起调偏低或气息托不住；开口前先听主音 do，高音前提前吸气。',
            action: { label: '听本曲主音 do', run: () => { smf?.playTonic?.(); } },
          });
        } else {
          items.push({
            kind: 'warn', tag: '整体偏高',
            text: '整体略偏高（平均 +' + summary.avgSigned + '¢），常见于喉部发紧或抢拍；放松肩颈，先听主音再贴着伴奏稳唱。',
            action: { label: '听本曲主音 do', run: () => { smf?.playTonic?.(); } },
          });
        }
      }
    }

    // 情况 5：音高起伏不稳
    if (bigErrRatio < 0.35 && Math.abs(summary.avgSigned) <= 20 && summary.avgAbs >= 48) {
      items.push({
        kind: 'warn', tag: '音高不稳',
        text: '总体音高中心对，但个别音忽高忽低（平均波动 ±' + summary.avgAbs + '¢）；建议降速拖稳长音，盯住绿色区练稳气息。',
        action: !isSlow ? { label: '切到 0.75× 慢练', run: () => { closeReportModal(); smf?.setSpeedRate?.(0.75); } } : null,
      });
    }

    // 情况 6：高音区或大跳进易跑调
    if (missNotes.length >= 2 && info && info.maxMidi > info.minMidi) {
      const highCut = info.minMidi + (info.maxMidi - info.minMidi) * 0.65;
      const highMiss = missNotes.filter(n => n.p >= highCut);
      if (info.maxMidi - info.minMidi >= 5 && highMiss.length / missNotes.length >= 0.6) {
        items.push({
          kind: 'warn', tag: '高音偏音',
          text: '偏音集中在高音区（第 ' + fmtBars(highMiss.map(n => n.bar)) + ' 小节），唱高音前提前深吸气，心里先“想高半格”再发声。',
        });
      } else if (Array.isArray(allNotes) && allNotes.length) {
        const leapMiss = missNotes.filter(n => {
          const prev = allNotes[n.index - 1];
          return prev && Math.abs(n.p - prev.p) >= 5;
        });
        if (leapMiss.length >= 2 && leapMiss.length / missNotes.length >= 0.45) {
          const b0 = leapMiss[0].bar;
          items.push({
            kind: 'warn', tag: '大跳进弱项',
            text: '偏音多出现在四度以上的大跳进（第 ' + fmtBars(leapMiss.map(n => n.bar)) + ' 小节），建议开「钢琴+人声」单小节循环模唱 3 遍。',
            action: { label: '循环第 ' + (b0 + 1) + ' 小节', run: () => { closeReportModal(); smf?.loopBar?.(b0); } },
          });
        }
      }
    }

    // 情况 7：局部卡壳（整体已稳，1–3 个小节偏音）
    if (summary.pct >= 60 && summary.pct < 80 && summary.weakBars.length >= 1 && summary.weakBars.length <= 3) {
      const w0 = summary.worstBar ?? summary.weakBars[0];
      items.push({
        kind: 'info', tag: '定点攻克',
        text: '整曲框架已很稳，只需定点攻克第 ' + fmtBars(summary.weakBars) + ' 小节，循环刷 3 遍就能过关。',
        action: { label: '循环重练第 ' + (w0 + 1) + ' 小节', run: () => { closeReportModal(); smf?.loopBar?.(w0); } },
      });
    }

    // 兜底：若上述特殊特征均未命中但仍有偏音
    if (!items.length && summary.weakBars.length) {
      const w0 = summary.worstBar ?? summary.weakBars[0];
      items.push({
        kind: 'info', tag: '练习建议',
        text: '建议先用「钢琴+人声」循环第 ' + fmtBars(summary.weakBars) + ' 小节听熟音高，再关闭人声独立跟唱。',
        action: { label: '循环第 ' + (w0 + 1) + ' 小节', run: () => { closeReportModal(); smf?.loopBar?.(w0); } },
      });
    }
    return items.slice(0, 3);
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
      rep.textContent = '音准命中 ' + summary.pct + '%（' + summary.hit + '/' + summary.total + ' 音）· 偏音小节：第 ' + label + ' 小节';
      if (flagBtn) flagBtn.hidden = false;
    } else {
      rep.textContent = '音准命中 ' + summary.pct + '%（' + summary.hit + '/' + summary.total + ' 音）· 整体音准很稳！';
      if (flagBtn) flagBtn.hidden = true;
    }
  }

  function closeReportModal() {
    const mask = $('#prMask'), dlg = $('#prDialog');
    if (mask) mask.classList.remove('open');
    if (dlg) dlg.classList.remove('open');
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
    const yOfCents = c => {
      const clamped = Math.max(-75, Math.min(75, c));
      return padT + ((75 - clamped) / 150) * plotH;
    };
    const xOfIdx = i => notes.length <= 1 ? (padL + plotW / 2) : (padL + (i / (notes.length - 1)) * plotW);
    const add = (tag, attrs, text, parent = svg) => {
      const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      if (text != null) el.textContent = text;
      parent.appendChild(el);
      return el;
    };

    // ±50¢ 舒适绿色音准带（贴合普通音乐课视唱标准）
    const yHi = yOfCents(50), yLo = yOfCents(-50), yZero = yOfCents(0);
    add('rect', { x: padL, y: yHi, width: plotW, height: yLo - yHi, fill: 'rgba(67,102,76,.12)', rx: 3 });
    for (const [val, lbl] of [[60, '+60¢'], [0, '0¢'], [-60, '-60¢']]) {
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

    // 连线
    if (notes.length > 1) {
      const pts = notes.map((n, i) => xOfIdx(i).toFixed(1) + ',' + yOfCents(n.cents).toFixed(1)).join(' ');
      add('polyline', { points: pts, fill: 'none', stroke: 'rgba(43,43,43,.38)', 'stroke-width': 1.6 });
    }

    // 音符散点（点击可直跳对应音符）
    notes.forEach((n, i) => {
      const x = xOfIdx(i), y = yOfCents(n.cents);
      const color = Math.abs(n.cents) <= 50 ? 'var(--ok)' : (Math.abs(n.cents) <= 65 ? '#b7791f' : 'var(--stamp)');
      const dot = add('circle', {
        cx: x, cy: y, r: notes.length > 35 ? 3.8 : 4.8,
        fill: color, stroke: '#fffdf7', 'stroke-width': 1.5, class: 'pr-dot',
      });
      const sign = n.cents > 0 ? '+' : '';
      add('title', {}, '第 ' + (n.bar + 1) + ' 小节 · ' + n.name + '（' + midiName(n.p) + '）· ' + sign + n.cents + '¢（点击定位）', dot);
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
      const item = summary.byBar.get(b);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pr-bar-tile';
      let cls = 'idle', sub = '未测', tip = '第 ' + (b + 1) + ' 小节（未测）· 点击跳转';
      if (item) {
        if (item.miss === 0) {
          cls = 'ok';
          sub = '准';
          tip = '第 ' + (b + 1) + ' 小节 · 全部命中 · 点击跳转';
        } else {
          const wc = item.worstCents;
          const sign = wc > 0 ? '+' : '';
          if (Math.abs(wc) >= 115) {
            cls = 'bad';
            sub = '错音/慢拍';
            tip = '第 ' + (b + 1) + ' 小节 · 最偏 ' + sign + wc + '¢（疑似错音或慢拍）· 点击跳转';
          } else {
            cls = Math.abs(wc) > 75 ? 'bad' : 'warn';
            sub = sign + wc + '¢';
            tip = '第 ' + (b + 1) + ' 小节 · 最偏 ' + sign + wc + '¢ · 点击跳转';
          }
        }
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

  function openReportModal(summary) {
    const mask = $('#prMask'), dlg = $('#prDialog');
    if (!dlg) return;
    const info = window.SMF?.pieceInfo?.();
    const titleEl = $('#prTitle');
    if (titleEl) titleEl.textContent = info ? ('音准可视化报告 · ' + info.no + ' ' + info.title) : '音准可视化报告';
    const emptyEl = $('#prEmpty'), contentEl = $('#prContent');
    if (!summary) {
      if (emptyEl) emptyEl.hidden = false;
      if (contentEl) contentEl.hidden = true;
    } else {
      if (emptyEl) emptyEl.hidden = true;
      if (contentEl) contentEl.hidden = false;
      renderRingSvg($('#prRing'), summary.pct);
      $('#prHitSub').textContent = summary.hit + ' / ' + summary.total + ' 音命中';
      const tend = Math.abs(summary.avgSigned) <= 15 ? '整体稳定 ✓'
        : (summary.avgSigned < 0 ? '整体略偏低 ↓' : '整体略偏高 ↑');
      $('#prBiasVal').textContent = '平均 ±' + summary.avgAbs + '¢';
      $('#prBiasSub').textContent = tend;
      $('#prWeakVal').textContent = summary.weakBars.length ? (summary.weakBars.length + ' 个小节') : '零偏音小节';
      $('#prWeakSub').textContent = summary.weakBars.length
        ? ('第 ' + summary.weakBars.slice(0, 5).map(b => b + 1).join('、') + ' 小节')
        : '可以冲纯谱模考';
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
    if (mask) mask.classList.add('open');
    dlg.classList.add('open');
  }

  function showReport(openModal = true) {
    const summary = computeSummary();
    updateInlineSummary(summary);
    if (openModal) openReportModal(summary);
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
      st.textContent = state === 'ok' ? '准' : state === 'low' ? '偏低 ↑' : state === 'high' ? '偏高 ↓' : '聆听中';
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
      resetStats();
    }
    const target = smf?.currentTargetNote?.() || null;
    const targetText = target ? ('目标 ' + target.name + '（' + midiName(target.p) + '）') : '自由校音';

    if (!res) {
      P.silentFrames++;
      if (P.silentFrames > 10) {
        P.recent.length = 0;
        P.holdStart = 0;
        const msg = rms >= 0.0025 ? '有声音，请稳定唱出元音…' : '请唱出音高…';
        updateGauge(null, msg, targetText, 'idle');
      }
      P.raf = requestAnimationFrame(tick);
      return;
    }
    P.silentFrames = 0;

    P.recent.push(res.midi);
    if (P.recent.length > 3) P.recent.shift();
    const smoothMidi = median(P.recent);
    const nearestMidi = Math.round(smoothMidi);
    const sol = smf?.solfaOf ? smf.solfaOf(nearestMidi).name : midiName(nearestMidi);

    let cents;
    let matchedTarget = target;
    // 播放跟唱时考虑双向延迟窗口（滞后 300ms ~ 提前 100ms）：优先匹配最贴近当前音高的相邻音符
    const candidates = smf?.scoringTargets ? smf.scoringTargets(0.30, 0.10) : (target ? [target] : []);
    if (candidates.length) {
      let best = candidates[0], bestC = centsDiff(smoothMidi, best.p, P.ignoreOctave);
      for (let i = 1; i < candidates.length; i++) {
        const c = centsDiff(smoothMidi, candidates[i].p, P.ignoreOctave);
        if (Math.abs(c) < Math.abs(bestC)) { best = candidates[i]; bestC = c; }
      }
      matchedTarget = best;
      cents = bestC;
    } else if (target) {
      cents = centsDiff(smoothMidi, target.p, P.ignoreOctave);
    } else {
      cents = Math.round((smoothMidi - nearestMidi) * 100);
    }

    const shownTargetText = matchedTarget
      ? ('目标 ' + matchedTarget.name + '（' + midiName(matchedTarget.p) + '）')
      : '自由校音';
    const state = Math.abs(cents) <= 50 ? 'ok' : (cents < 0 ? 'low' : 'high');
    const sign = cents > 0 ? '+' : '';
    updateGauge(cents, '唱出 ' + sol + '（' + midiName(nearestMidi) + ' ' + sign + cents + '¢）', shownTargetText, state);

    // 播放跟唱或跟弹等待跟唱时统计每音/每小节误差
    if (matchedTarget && (smf?.isPlaying?.() || smf?.isWaitMode?.())) {
      let rec = P.noteStats.get(matchedTarget.index);
      if (!rec) {
        rec = { index: matchedTarget.index, bar: matchedTarget.bar, s: matchedTarget.s, p: matchedTarget.p, name: matchedTarget.name, samples: [] };
        P.noteStats.set(matchedTarget.index, rec);
      }
      if (Math.abs(cents) <= 240) rec.samples.push(cents);
    }

    // 与跟弹等待模式联动：唱准目标音（±60¢）持续 95ms 自动推进下一音
    if (target && smf?.isWaitMode?.()) {
      const waitCents = centsDiff(smoothMidi, target.p, P.ignoreOctave);
      if (Math.abs(waitCents) <= 60 && now - P.lastAdvanceAt > 280) {
        if (P.holdTargetIdx !== target.index) {
          P.holdTargetIdx = target.index;
          P.holdStart = now;
        } else if (now - P.holdStart >= 95) {
          P.lastAdvanceAt = now;
          P.holdStart = 0;
          P.holdTargetIdx = -1;
          smf.inputNote(target.p, { source: 'mic', ignoreOctave: P.ignoreOctave });
        }
      } else {
        P.holdStart = 0;
      }
    }

    P.raf = requestAnimationFrame(tick);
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
    if (bar) bar.hidden = false;
    if (errEl) {
      errEl.hidden = false;
      errEl.dataset.kind = 'error';
      errEl.textContent = msg;
    }
    if (retryBtn) retryBtn.hidden = !canRetry;
  }

  async function start(selectedDeviceId) {
    if (P.active) stop(true);
    const bar = $('#pitchBar'), btn = $('#micBtn'), errEl = $('#pitchErr'), retryBtn = $('#pitchRetry');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; errEl.dataset.kind = ''; }
    if (retryBtn) retryBtn.hidden = true;

    if (window.isSecureContext === false) {
      showMicError(await diagnoseMicError({ name: 'SecurityError' }, 'mic'), false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia && !getLegacyUserMedia()) {
      showMicError(await diagnoseMicError({ name: 'UnsupportedError' }, 'mic'), false);
      return;
    }

    // 同步在用户点击手势内预热共享 AudioContext（避免 iOS/移动端异步后丢失手势激活或创建双上下文冲突）
    const sharedCtx = window.SMF?.ensure?.() || null;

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
        if (deny || primaryAudio === true) throw e;
        stream = await callGetUserMedia({ audio: true });
      }
    } catch (err) {
      if (btn) btn.setAttribute('aria-pressed', 'false');
      if ($('#mMicBtn')) $('#mMicBtn').setAttribute('aria-pressed', 'false');
      showMicError(await diagnoseMicError(err, 'mic'), true);
      return;
    }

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
      await ctx.resume().catch(() => {});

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
      if (btn) btn.setAttribute('aria-pressed', 'false');
      showMicError(await diagnoseMicError(err, 'audio'), true);
      return;
    }

    if (track) {
      track.onended = () => {
        if (!P.active) return;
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
    P.active = true;
    P.recent.length = 0;
    P.startedAt = performance.now();
    P.everHeardSignal = false;
    P.silentFrames = 0;
    resetStats();

    if (bar) bar.hidden = false;
    if (btn) btn.setAttribute('aria-pressed', 'true');
    if ($('#mMicBtn')) $('#mMicBtn').setAttribute('aria-pressed', 'true');
    updateLevel(0);
    updateGauge(null, '请唱出音高…', '准备就绪', 'idle');
    void refreshDevices(stream);
    P.raf = requestAnimationFrame(tick);
  }

  function stop(keepBarOpen = false) {
    P.active = false;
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
    if (btn) btn.addEventListener('click', () => { if (P.active) stop(false); else start(); });
    const closeBtn = $('#pitchClose');
    if (closeBtn) closeBtn.addEventListener('click', () => stop(false));
    const retryBtn = $('#pitchRetry');
    if (retryBtn) retryBtn.addEventListener('click', () => start());
    const devSel = $('#pitchDev');
    if (devSel) {
      devSel.addEventListener('change', () => {
        P.deviceId = devSel.value;
        if (P.active) start(P.deviceId);
      });
    }
    const octBtn = $('#pitchOct');
    if (octBtn) {
      octBtn.setAttribute('aria-pressed', String(P.ignoreOctave));
      octBtn.addEventListener('click', () => {
        P.ignoreOctave = !P.ignoreOctave;
        octBtn.setAttribute('aria-pressed', String(P.ignoreOctave));
        octBtn.textContent = P.ignoreOctave ? '忽略八度：开' : '忽略八度：关';
      });
    }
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
        if (P.active && P.noteStats.size > 0) showReport(true);
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.PitchMeter = { start, stop, yinDetect, showReport, buildAdvice };
})();
