/* 线性五线谱播放器（2.0 原型 v2）
 * 横坐标 x = XL + V * beat（严格正比于拍数）；
 * 滚动速度 = V * BPM / 60 像素每秒 —— 改 BPM 只改滚动速度与发声间隔。
 */
(function () {
  'use strict';

  const SP = 13;            // 谱表线间距
  const V = 112;             // 每拍宽度（px）
  const LX = 120;           // 检测线距视口左侧像素（= 谱面左边距）
  const XL = LX;
  const Y_BOTTOM = 108;     // 最下面一根谱线
  const STAFF_TOP = Y_BOTTOM - 4 * SP;
  const PAD = 54;           // 顶部留白，容下高音区向上的符干与符杠
  const MID_Y = Y_BOTTOM - 2 * SP;
  const BAR_PAD_L = 22, BAR_PAD_R = 22;

  const DEG_STEP = { 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' };
  const DEG_NAME = { '1': 'do', '2': 're', '3': 'mi', '4': 'fa', '5': 'sol', '6': 'la', '7': 'ti' };
  const PC = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
  const SHARP = new Set([1, 3, 6, 8, 10]);

  const S = {
    pieces: null, notesDb: null, piece: null, notes: [], bpm: 100, scale: 1,
    voice: 'piano', mix: 58, labelMode: 'fixed', playing: false, startCtx: 0, startBeat: 0, syncMs: 0,
    metro: false, metroNext: null, faster: false, flags: {}, exam: null, examPrev: null,
    wait: false, waitIdx: 0, waitHint: true, waitDone: false, waitStats: { ok: 0, wrong: 0 }, waitRange: null,
    totalBeats: 0, bpb: 2, raf: 0, schedTimer: 0, playSeq: 0, scheduled: [],
    previewSeq: 0, previews: [], scrollCutY: 0,
    curIndex: -1, activeMidi: null, geo: [], sc: 1, off: 0,
  };
  const SUBS = new Set();
  const END_SUBS = new Set();
  function notifyState() {
    SUBS.forEach(fn => { try { fn(); } catch (e) { } });
  }
  function notifyPlayEnd() {
    END_SUBS.forEach(fn => { try { fn(); } catch (e) { } });
  }
  function isDotted(d) {
    const v = d / 1.5;
    if (!(v > 0)) return false;
    const lg = Math.log(v) / Math.LN2;
    return Math.abs(lg - Math.round(lg)) < 1e-4;
  }

  const $ = (s, r) => (r || document).querySelector(s);
  const NS = 'http://www.w3.org/2000/svg';

  /* ---------------- 音高 ---------------- */
  function diatonic(midi) {
    const pc = PC[((midi % 12) + 12) % 12];
    return (Math.floor(midi / 12) - 1) * 7 + pc;
  }
  const D_E4 = 30;
  const yOf = midi => Y_BOTTOM - (diatonic(midi) - D_E4) * (SP / 2);
  /** 与 1.0 的 notationOf 一致：以 doPc 为 1，算级数名、升号与八度（八度点用 oct 表示） */
  /* 黑键唱名：与采样库（Sotorrio 十二音唱名）一致，黑键唱 ga/nu/jur/ki/pe，
     不再写成 \u201c#do\u201d，保证谱面标出来的字就是人声唱出来的字 */
  const ACC_NAME = { 1: 'ga', 3: 'nu', 6: 'jur', 8: 'ki', 10: 'pe' };
  function solfaOf(midi) {
    const rel = midi - (60 + (S.doPc || 0));
    const oct = Math.floor(rel / 12);
    const pc = ((rel % 12) + 12) % 12;
    if (ACC_NAME[pc]) return { name: ACC_NAME[pc], oct: oct };
    return { name: DEG_NAME[DEG_STEP[pc]] || 'do', oct: oct };
  }
  const sylOf = midi => solfaOf(midi).name;

  /* ---------------- 数据 ---------------- */
  function notice(text) {
    const el = $('#notice');
    if (!el) return;
    el.textContent = text;
    el.hidden = !text;
  }
  async function readData(name) {
    const ctrl=new AbortController();
    const timeout=setTimeout(()=>ctrl.abort(),20000);
    try {
      const response=await fetch('data/'+name+'.json?v='+window.SMF_VERSION,{signal:ctrl.signal});
      if (!response.ok) throw new Error(name+' HTTP '+response.status);
      return await response.json();
    } catch(error) {
      if(ctrl.signal.aborted) throw new Error('曲谱加载超时，请重试');
      throw error;
    } finally {clearTimeout(timeout);}
  }
  async function boot() {
    const [p, n, k] = await Promise.all([readData('pieces'), readData('notes'), readData('keys')]);
    if (!Array.isArray(p?.pieces) || !p.pieces.length || !Array.isArray(k)) throw new Error('曲目或调号格式无效');
    for (const piece of p.pieces) {
      const list = n[piece.id];
      if (!Array.isArray(list) || list.length !== piece.noteCount || !list.length ||
          ![2,3,4].includes(piece.bpb) || piece.meter !== piece.bpb + '/4' ||
          !(piece.bpm > 0) || piece.beats !== piece.bars * piece.bpb ||
          !k.some(key=>key.no===piece.no) ||
          list.some((v,i)=> !Number.isInteger(v.p) || v.p<48 || v.p>83 ||
            !Number.isFinite(v.s) || !Number.isFinite(v.d) || v.d<=0 || v.s<0 ||
            v.s+v.d > piece.beats || v.bar!==Math.floor(v.s/piece.bpb) ||
            (i && v.s < list[i-1].s + list[i-1].d))) throw new Error('曲谱格式无效 ' + piece.no);
    }
    S.keys = Array.isArray(k) ? k : (k.keys || []);
    S.pieces = p.pieces || p;
    S.notesDb = n;
    const want = new URLSearchParams(location.search).get('p') || '08';
    for (const piece of S.pieces) {
      const pick = document.createElement('span'), title = document.createElement('button'), mark = document.createElement('button');
      pick.className = 'pick';
      title.dataset.no = piece.no;
      title.textContent = piece.no+' '+piece.title;
      mark.className = 'mark';
      function status(level) {
        mark.dataset.level = level;
        mark.textContent = ['○','●','✓'][level];
        mark.title = piece.title+' · '+['未练','练习中','已掌握'][level];
        mark.setAttribute('aria-label',mark.title);
      }
      status(Number(pref('progress.'+piece.no,'0')) % 3 || 0);
      mark.onclick = () => {
        const level = (+mark.dataset.level+1)%3;
        status(level); remember('progress.'+piece.no,level); syncHud();
      };
      title.onclick = () => {
        const url = new URL(location.href);
        url.searchParams.set('p',piece.no);
        history.replaceState(null,'',url);
        load(piece.no);
        window._closeMobileSheets?.();
      };
      pick.append(title,mark); $('#picks').appendChild(pick);
    }
    load(want);
    const b0 = new URLSearchParams(location.search).get('beat');
    if (b0 != null) seekBeat(+b0);
  }

  function notesOf(no) {
    const v = S.notesDb[String(Number(no))];
    return (v && (v.notes || v)) || [];
  }

  function load(no, opts = {}) {
    // 换曲只换谱面，不自动发声：先停掉正在播放的时间线，停在开头等用户按播放
    if (!opts.keepExam && S.exam) {
      restorePreferences();
    }
    S.loading = S.counting = false; $('#countBadge').textContent = '';
    S.playSeq++;
    stopSched();
    stopPreviews();
    if (S.playing) { S.playing = false; try { stopAudio(); } catch (e) { } }
    cancelAnimationFrame(S.raf);
    setPlayButton(false);
    S.piece = S.pieces.find(x => String(Number(x.no)) === String(Number(no))) || S.pieces[0];
    S.notes = notesOf(S.piece.no).filter(x => x && x.p)
      .slice().sort((a, b) => a.s - b.s).map((n, index) => ({ index, p: n.p, s: n.s, d: n.d, _done: false }));
    // 首调唱名：大调主音=do，小调按关系大调（主音唱 la）
    const k = (S.keys || []).find(x => String(x.no) === String(S.piece.no)) || {};
    const t = (typeof k.tonicPc === 'number') ? k.tonicPc : 0;
    S.keyDoPc = k.mode === 'minor' ? (t + 3) % 12 : t;
    try {
      const m = JSON.parse(localStorage.getItem('smf2.key') || '{}');
      if (typeof m[String(S.piece.no)] === 'number') S.keyDoPc = m[String(S.piece.no)];
      if (m.__mode === 'fixed' || m.__mode === 'key') S.labelMode = m.__mode;
    } catch (e) { }
    S.doPc = S.labelMode === 'key' ? S.keyDoPc : 0;
    S.keyName = k.key || '';
    if ($('#key')) $('#key').value = S.keyDoPc;
    if ($('#mode')) $('#mode').value = S.labelMode;
    S.bpm = S.piece.bpm;
    // 每首曲自己的速度：换曲回来沿用上次调好的 BPM（抽考模式强制用原速且不覆写记忆）
    if (!opts.examBpm) {
      try {
        const mem = JSON.parse(localStorage.getItem('smf2.bpm') || '{}');
        const kb = mem[String(S.piece.no)];
        if (typeof kb === 'number') S.bpm = Math.max(30, Math.min(240, Math.round(kb)));
      } catch (e) { }
    }
    S.totalBeats = S.piece.beats;
    S.loopA = S.loopB = null; S.selectLoop = false; S.faster = false;
    S.bpb = S.piece.bpb || 2;
    $('#wrap').scrollTo(0,0);
    build(); syncHud(); seekBeat(0);
    applyScale(); render(); notifyState();
    const activePick = document.querySelector('#picks button.on')?.closest('.pick');
    if (activePick && typeof activePick.scrollIntoView === 'function') {
      activePick.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
    if (audioWarmed) warmCurrent();
  }

  /* ---------------- 排版 ---------------- */
  function pref(key, fallback) {
    try { return localStorage.getItem('smf2.' + key) ?? fallback; } catch { return fallback; }
  }
  function remember(key, value) {
    try { localStorage.setItem('smf2.' + key, value); } catch { notice('浏览器未能保存设置，本次练习仍可继续'); }
  }
  S.view = pref('view', 'sheet');
  S.mask = pref('mask', 'all');
  S.countIn = pref('count', '1') === '1';
  const savedVoice = pref('voice', 'piano');
  if (savedVoice === 'piano' || savedVoice === 'jennifer' || savedVoice === 'both') S.voice = savedVoice;
  const volume = Number(pref('volume','90'));
  S.volume = Number.isFinite(volume) ? Math.max(0, Math.min(100,volume)) : 90;
  const savedMix = Number(pref('mix', '58'));
  if (Number.isFinite(savedMix)) S.mix = Math.max(0, Math.min(100, Math.round(savedMix)));
  try {
    const rawFlags = JSON.parse(pref('flags', '{}'));
    if (rawFlags && typeof rawFlags === 'object' && !Array.isArray(rawFlags)) S.flags = rawFlags;
  } catch {}
  function getFlags(no = S.piece?.no) {
    const list = S.flags[String(no)];
    return Array.isArray(list) ? list : [];
  }
  function toggleFlag(barIdx) {
    if (!S.piece) return;
    const key = String(S.piece.no);
    const set = new Set(getFlags(key));
    if (set.has(barIdx)) set.delete(barIdx); else set.add(barIdx);
    const arr = [...set].sort((a, b) => a - b);
    if (arr.length) S.flags[key] = arr; else delete S.flags[key];
    remember('flags', JSON.stringify(S.flags));
    paintFlags();
    buildProgress();
    syncMobileDock();
  }
  function paintFlags() {
    const set = new Set(getFlags());
    document.querySelectorAll('#score .bar-head').forEach(el => {
      el.classList.toggle('flagged', set.has(+el.dataset.bar));
      el.setAttribute('aria-pressed', String(set.has(+el.dataset.bar)));
    });
  }
  const isSheet = () => S.view === 'sheet';
  const loopStart = () => S.loopB == null ? 0 : S.loopA * S.bpb;
  const loopEnd = () => S.loopB == null ? S.totalBeats : Math.min(S.totalBeats, (S.loopB+1)*S.bpb);

  // A sustained note has one attack. Only its visible or selected portion is clipped.
  function noteSegment(note, start, end) {
    const s = Math.max(note.s, start);
    const d = Math.min(note.s + note.d, end) - s;
    return { ...note, s, d, bar: Math.floor(s / S.bpb) };
  }

  function beamGroups(notes) {
    const groups = [];
    let group = [];
    for (const n of notes) {
      const prev = group[group.length - 1];
      const short = n.d <= .5 + 1e-6;
      // 同拍内首尾相接的八分和十六分音符组成一组。
      if (prev && (!short || Math.floor(prev.s + 1e-6) !== Math.floor(n.s + 1e-6) ||
          Math.abs(prev.s + prev.d - n.s) >= 1e-6)) {
        if (group.length > 1) groups.push(group);
        group = [];
      }
      if (short) group.push(n);
    }
    if (group.length > 1) groups.push(group);
    return groups;
  }

  const REST_DURATIONS = [4, 2, 1, .5, .25];
  function restsInBar(bar) {
    const rests = [];
    let at = bar.start;
    for (const n of [...bar.notes, { s: bar.end, d: 0 }]) {
      while (at < n.s - .001) {
        const index = REST_DURATIONS.findIndex(d => d <= n.s - at + .001);
        const rest = index < 0 ? REST_DURATIONS.length - 1 : index;
        rests.push({ b: at, glyph: String.fromCharCode(0xe4e3 + rest) });
        at += REST_DURATIONS[rest];
      }
      at = Math.max(at, n.s + n.d);
    }
    return rests;
  }

  const hasAccidental = midi => SHARP.has((midi % 12 + 12) % 12);

  function opticalSlots(bar) {
    const at = new Map(bar.notes.map(n => [n.s, n]));
    const beamed = new Set(bar.groups.flat());
    const beats = [...new Set([bar.start, ...at.keys(), ...bar.rests.map(r => r.b), bar.end])]
      .sort((a, b) => a - b);
    return beats.slice(0, -1).map((b, i) => {
      const next = beats[i + 1], note = at.get(b), nextNote = at.get(next);
      const base = Math.max(38, 28 + 30 * (next - b) ** .62);
      const dot = note && isDotted(note.d) ? 10 : 0;
      const flag = note && note.d <= .76 && !beamed.has(note) ? 12 : 0;
      const accidental = nextNote && hasAccidental(nextNote.p) ? 12 : 0;
      return { b, width: base + dot + flag + accidental };
    });
  }

  function renderScoreInto(svg, cfg) {
    svg.replaceChildren();
    svg.dataset.mask = cfg.mask;
    const sheet = cfg.sheet;
    const geo = [], beamOf = {}, rows = [];
    const totalBeats = cfg.totalBeats, bpb = cfg.bpb, allNotes = cfg.notes;
    const count = Math.ceil(totalBeats / bpb);
    const perRow = cfg.perRow || (sheet ? (window.innerWidth < 640 ? 2 : 4) : Math.max(1, count));
    const measures = Array.from({length: count}, (_, i) => {
      const start = i * bpb, end = Math.min(start + bpb, totalBeats);
      const notes = allNotes.filter(n => n.s + n.d > start && n.s < end).map(n => ({
        ...noteSegment(n, start, end), tieIn: n.s < start, tieOut: n.s + n.d > end,
      }));
      const bar = { i, start, end, notes, groups: beamGroups(notes) };
      bar.rests = restsInBar(bar);
      if (sheet) {
        bar.slots = opticalSlots(bar);
        bar.slotWidth = bar.slots.reduce((sum, slot) => sum + slot.width, 0);
      }
      return bar;
    });
    for (let i = 0; i < count; i += perRow) {
      const bars = measures.slice(i, i + perRow);
      const startX = sheet ? (i ? 70 : 104) : XL;
      const slotWidth = sheet ? bars.reduce((sum, bar) => sum + bar.slotWidth, 0) : 0;
      const fixedWidth = startX + bars.length * (BAR_PAD_L + BAR_PAD_R);
      rows.push({ bars, startX, slotWidth, fixedWidth });
    }
    const target = sheet ? Math.max(cfg.targetWidth || (perRow === 2 ? 400 : 820),
      ...rows.map(row => row.fixedWidth + row.slotWidth)) : 0;
    const fullRows = sheet ? rows.filter(row => row.bars.length === perRow) : [];
    const stretch = row => (target - row.fixedWidth) / Math.max(1, row.slotWidth);
    const average = fullRows.length ? fullRows.reduce((sum, row) => sum + stretch(row), 0) / fullRows.length : 1;
    let width = sheet ? 0 : XL + V * totalBeats + 140;
    let height = 0;
    let scrollCutY = 0;
    rows.forEach((row, index) => {
      let x = row.startX;
      const factor = sheet && row.bars.length === perRow ? stretch(row) : average;
      for (const bar of row.bars) {
        bar.x = x;
        if (sheet) {
          x += BAR_PAD_L;
          bar.anchors = bar.slots.map(slot => {
            const anchor = { b: slot.b, x };
            x += slot.width * factor;
            return anchor;
          });
          x += BAR_PAD_R;
          bar.anchors.push({ b: bar.end, x });
        } else {
          x = XL + V * bar.end;
        }
        bar.width = x - bar.x;
      }
      row.top = height;
      row.endX = x;
      if (sheet) width = Math.max(width, x + 20);
      const cut = drawRowInto(svg, row, index, { sheet, totalBeats, bpb, doPc: cfg.doPc, geo, beamOf, interactive: cfg.interactive, flagSet: cfg.flagSet });
      if (!sheet) scrollCutY = cut;
      height += row.height;
    });
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    return { geo, beamOf, rows, width, height, scrollCutY };
  }

  function build() {
    S.curIndex = -2;
    S.followRow = null; S.revealInit = false; S.revealBeat = null;
    const svg = $('#score');
    const sheet = isSheet();
    $('#stage').classList.toggle('sheet', sheet);
    const wrapW = Math.max(280, ($('#wrap')?.clientWidth || window.innerWidth) - 12);
    S.lastBuildW = wrapW;
    const perRow = sheet
      ? (wrapW < 520 ? 2 : (wrapW < 780 ? 3 : 4))
      : Math.max(1, Math.ceil(S.totalBeats / S.bpb));
    const res = renderScoreInto(svg, {
      sheet, notes: S.notes, totalBeats: S.totalBeats, bpb: S.bpb, doPc: S.doPc || 0,
      mask: S.mask, perRow,
      targetWidth: Math.max(perRow === 2 ? 360 : (perRow === 3 ? 600 : 820), wrapW - 8),
      interactive: true, flagSet: new Set(getFlags()),
    });
    S.geo = res.geo; S.beamOf = res.beamOf; S.rows = res.rows;
    S.width = res.width; S.height = res.height;
    if (!sheet) S.scrollCutY = res.scrollCutY;
    applyScale();
    updateLoop();
    paintFlags();
    buildProgress();
    syncMobileDock();
  }

  function interpolate(anchors, value, input, output) {
    const i = anchors.findIndex(a => a[input] >= value);
    if (i < 0) return anchors[anchors.length - 1][output];
    if (i === 0) return anchors[0][output];
    const lo = anchors[i - 1], hi = anchors[i];
    const fraction = (value - lo[input]) / (hi[input] - lo[input]);
    return lo[output] + fraction * (hi[output] - lo[output]);
  }

  function position(bar, beat) {
    return bar.anchors ? interpolate(bar.anchors, beat, 'b', 'x') : XL + V * beat;
  }

  function drawRowInto(svg, row, rowIndex, ctx) {
    const g = document.createElementNS(NS,'g');
    row.el = g;
    g.setAttribute('transform','translate(0,'+(row.top+PAD)+')');
    svg.appendChild(g);
    const notes = row.bars.flatMap(b => b.notes);
    const eachNote = fn => notes.forEach(n => fn(n,n.index));
    const add = (tag, a, text) => {
      const el = document.createElementNS(NS, tag);
      for (const k in a) el.setAttribute(k, a[k]);
      if (text != null) el.textContent = text;
      g.appendChild(el);
      return el;
    };

    const sheet = ctx.sheet, interactive = ctx.interactive, flagSet = ctx.flagSet || new Set();
    const geo = ctx.geo, beamOf = ctx.beamOf;
    const solfaFor = midi => {
      const rel = midi - (60 + (ctx.doPc || 0));
      const oct = Math.floor(rel / 12);
      const pc = ((rel % 12) + 12) % 12;
      if (ACC_NAME[pc]) return { name: ACC_NAME[pc], oct };
      return { name: DEG_NAME[DEG_STEP[pc]] || 'do', oct };
    };
    for (const bar of row.bars) {
      if (interactive) {
        bar.area = add('rect',{x:sheet ? bar.x : bar.x-12,y:-PAD,width:bar.width,height:1,class:'loop-area'});
        const head = document.createElementNS(NS,'g');
        head.setAttribute('class','bar-head' + (flagSet.has(bar.i) ? ' flagged' : ''));
        head.setAttribute('data-bar', bar.i);
        head.setAttribute('role','button');
        head.setAttribute('tabindex','0');
        head.setAttribute('aria-pressed',String(flagSet.has(bar.i)));
        head.setAttribute('aria-label','标记第 ' + (bar.i+1) + ' 小节');
        const hit = document.createElementNS(NS,'rect');
        hit.setAttribute('x',bar.x-26); hit.setAttribute('y',STAFF_TOP-60);
        hit.setAttribute('width',56); hit.setAttribute('height',56);
        hit.setAttribute('class', 'bar-flag-hit');
        const num = document.createElementNS(NS,'text');
        num.setAttribute('x', bar.x - 10); num.setAttribute('y', STAFF_TOP - 28);
        num.setAttribute('class', 'bar-number');
        num.textContent = bar.i + 1;
        const fx = bar.x + (bar.i + 1 >= 10 ? 7 : 1);
        const fy = STAFF_TOP - 28;
        const flag = document.createElementNS(NS,'path');
        flag.setAttribute('d', 'M' + fx + ' ' + fy + ' v-10 l8 3.2 l-8 3.2 z');
        flag.setAttribute('class', 'bar-flag');
        head.append(hit, num, flag);
        g.appendChild(head);
      } else {
        add('text',{x:bar.x-10,y:STAFF_TOP-28,class:'bar-number'},bar.i+1);
      }
      if (!sheet) {
        for (let t = bar.start + 1; t < bar.end; t++) {
          const x = position(bar, t);
          add('line',{x1:x,x2:x,y1:STAFF_TOP,y2:Y_BOTTOM,class:'weak'});
        }
      }
      const edge = bar.x + bar.width;
      const final = bar.end === ctx.totalBeats;
      const x = sheet || final ? edge : edge - 12;
      if (final) {
        add('line',{x1:x-5.5,x2:x-5.5,y1:STAFF_TOP,y2:Y_BOTTOM,class:'bar-thin'});
        add('line',{x1:x,x2:x,y1:STAFF_TOP,y2:Y_BOTTOM,class:'bar-thick'});
      } else {
        add('line',{x1:x,x2:x,y1:STAFF_TOP,y2:Y_BOTTOM,class:'bar'});
      }
      bar.notes.forEach(n => {
        n.pos = {i:n.index,x:position(bar,n.s),y:yOf(n.p),s:n.s,d:n.d,up:null};
        if (!n.tieIn) geo[n.index] = n.pos;
      });
    }
    const cursorAnchor = document.createElementNS(NS,'g');
    g.appendChild(cursorAnchor);
    for(let i=0;i<5;i++)
      add('line',{x1:20,x2:row.endX,y1:Y_BOTTOM-i*SP,y2:Y_BOTTOM-i*SP,class:'staff'});
    add('text',{x:26,y:Y_BOTTOM-SP,class:'clef'},'\uE050');
    if(!rowIndex) [ctx.bpb,4].forEach((digit,i) =>
      add('text',{x:sheet ? 68 : 72,y:STAFF_TOP+(1+i*2)*SP,class:'meter'},String.fromCharCode(0xe080+digit)));

    // 符头 / 加线 / 变音记号 / 附点
    eachNote((n, i) => {
      const gx = n.pos.x, gy = n.pos.y;
      const d = diatonic(n.p);
      for (let k = 28; k >= d; k -= 2)
        add('line', { x1: gx - 13, y1: Y_BOTTOM - (k - D_E4) * (SP / 2), x2: gx + 13, y2: Y_BOTTOM - (k - D_E4) * (SP / 2), class: 'ledger', 'data-i': i });
      for (let k = 40; k <= d; k += 2)
        add('line', { x1: gx - 13, y1: Y_BOTTOM - (k - D_E4) * (SP / 2), x2: gx + 13, y2: Y_BOTTOM - (k - D_E4) * (SP / 2), class: 'ledger', 'data-i': i });

      if (n.d >= 3.9) {
        add('ellipse', { cx: gx, cy: gy, rx: 10.5, ry: 6, class: 'whole-mask' });
        add('text', { x: gx, y: gy, class: 'head whole nh', 'data-i': i }, '\uE0A2');
      } else {
        add('ellipse', {
          cx: gx, cy: gy, rx: 8, ry: 5.7, 'data-i': i,
          class: n.d >= 1.98 ? 'head hollow nh' : 'head nh',
          transform: 'rotate(-13 ' + gx + ' ' + gy + ')',
        });
      }
      if (isDotted(n.d)) {
        const onLine = (d % 2) === 0;
        add('circle', { cx: gx + (n.d >= 3.9 ? 14.5 : 13), cy: onLine ? gy - 3.5 : gy,
          r: 2, class: 'dot', 'data-i': i });
      }
      if (hasAccidental(n.p)) add('text', { x: gx - 19, y: gy, class: 'acc', 'data-i': i }, '\uE262');
    });

    const stemX = (gg, up) => gg.x + (up ? 6.6 : -6.6);

    // 符杠
    const BEAM_GAP = 5.4;   // 两层符杠之间的距离
    row.bars.flatMap(bar => bar.groups).forEach(grp => {
      const gi = grp[0].index;
      const ys = grp.map(n => n.pos.y);
      const high = Math.min(...ys), low = Math.max(...ys);
      const up = low - MID_Y > MID_Y - high;
      const minStem = (grp.some(n => n.d <= .26) ? 3.8 : 3.5) * SP;
      const ty = up ? high - minStem : low + minStem;
      const ty2 = up ? ty + BEAM_GAP : ty - BEAM_GAP;
      grp.forEach(n => {
        const gg = n.pos;
        gg.up = up;
        add('line', { x1: stemX(gg, up), y1: gg.y + (up ? -3 : 3), x2: stemX(gg, up), y2: ty,
          class: 'stem', 'data-i': n.index });
        beamOf[n.index] = gi;
      });
      for (let k = 0; k + 1 < grp.length; k++) {
        const a = grp[k].pos, b = grp[k + 1].pos;
        add('path', { d: 'M' + stemX(a, up) + ' ' + ty + ' L' + stemX(b, up) + ' ' + ty, class: 'beam', 'data-beam': gi, 'data-i': a.i });
        if (grp[k].d <= .26 && grp[k + 1].d <= .26) {
          add('path', { d: 'M' + stemX(a, up) + ' ' + ty2 + ' L' + stemX(b, up) + ' ' + ty2, class: 'beam', 'data-beam': gi, 'data-i': a.i });
        }
      }
      // 孤立十六分音符（前后均非十六分）补短副符杠
      for (let k = 0; k < grp.length; k++) {
        if (grp[k].d > .26) continue;
        const left16 = k > 0 && grp[k - 1].d <= .26;
        const right16 = k + 1 < grp.length && grp[k + 1].d <= .26;
        if (!left16 && !right16) {
          const sx = stemX(grp[k].pos, up);
          const dir = k === 0 ? 1 : -1;
          add('path', { d: 'M' + sx + ' ' + ty2 + ' L' + (sx + dir * 12) + ' ' + ty2, class: 'beam', 'data-beam': gi, 'data-i': grp[k].index });
        }
      }
    });

    // 单音符的符干与符尾（全音符 d>=3.9 不画符干）
    eachNote((n, i) => {
      const gg = n.pos;
      if (gg.up !== null || n.d >= 3.9) return;
      const up = gg.y > MID_Y + 0.1;
      gg.up = up;
      const sx = stemX(gg, up), len = 3.5 * SP;
      const tip = up ? gg.y - len : gg.y + len;
      add('line', { x1: sx, y1: gg.y + (up ? -3 : 3), x2: sx, y2: tip, class: 'stem', 'data-i': i });
      if (n.d <= .76) {
        const code = (n.d <= .26 ? 0xe242 : 0xe240) + Number(!up);
        add('text', { x: sx, y: tip, class: 'flag', 'data-i': i }, String.fromCharCode(code));
      }
    });

    // Tied heads share a playback index, even when a line break splits the curve.
    function tie(n, left, right) {
      const side = n.pos.up ? 1 : -1;
      const y = n.pos.y + side * 9;
      const arch = side * Math.min(22, (right - left) * .24);
      const mid = (left + right) / 2;
      add('path', { class: 'tie', 'data-i': n.index, fill: '#111',
        d: `M${left} ${y} Q${mid} ${y+arch} ${right} ${y} Q${mid} ${y+arch+side*4} ${left} ${y}Z` });
    }
    notes.forEach((n, i) => {
      if (n.tieIn && i === 0) tie(n, row.startX - 6, n.pos.x - 3);
      if (n.tieOut) tie(n, n.pos.x + 3, (notes[i+1]?.pos.x ?? row.endX) - 3);
    });
    for (const bar of row.bars) {
      for (const { b, glyph } of bar.rests) {
        add('text',{x:position(bar,b),y:glyph === '\uE4E3' ? MID_Y - SP : MID_Y,class:'rest'},glyph);
      }
    }
    let bottom = Math.max(Y_BOTTOM,...notes.map(n => n.pos.y+7));
    for(const el of g.querySelectorAll('.ledger,.stem,.beam,.flag,.tie')) {
      const box = el.getBBox();
      if (box.height > 0) bottom = Math.max(bottom,box.y+box.height+(el.matches('.beam') ? 2.5 : 1));
    }
    const lyrY = Math.max(Y_BOTTOM+52, bottom+32);
    // 唱名（15px 放大字体 + 配套八度点间距）
    eachNote((n, i) => {
      if (n.tieIn) return;
      const sf = solfaFor(n.p);
      const cx = n.pos.x;
      add('text', { x: cx, y: lyrY, class: 'lyr', 'data-i': i }, sf.name);
      const cnt = Math.min(2, Math.abs(sf.oct));
      for (let k = 0; k < cnt; k++) {
        add('circle', {
          cx: cx + (k - (cnt - 1) / 2) * 5.2,
          cy: sf.oct > 0 ? lyrY - 17 : lyrY + 5,
          r: 1.7, class: 'od', 'data-i': i,
        });
      }
    });

    row.height = PAD + lyrY + 24;
    const cutY = Math.max(Y_BOTTOM + 12, lyrY - 25);
    if (interactive) {
      row.bars.forEach(bar => {
        bar.area.setAttribute('height', row.height);
        const ax = +bar.area.getAttribute('x'), aw = +bar.area.getAttribute('width');
        bar.edgeL = add('line',{x1:ax+1,x2:ax+1,y1:STAFF_TOP-14,y2:cutY,class:'loop-edge',visibility:'hidden'});
        bar.edgeR = add('line',{x1:ax+aw-1,x2:ax+aw-1,y1:STAFF_TOP-14,y2:cutY,class:'loop-edge',visibility:'hidden'});
      });
      // Limit each touch area to the midpoint between adjacent score events.
      if (sheet) notes.forEach(({index,pos,s},i) => {
        const {x,y} = pos;
        const left = i ? Math.max(x-26,(x+notes[i-1].pos.x)/2) : x-26;
        const right = i+1<notes.length ? Math.min(x+26,(x+notes[i+1].pos.x)/2) : x+26;
        add('rect',{x:left,y:y-26,width:right-left,height:52,class:'note-hit','data-i':index,'data-beat':s});
      });
      row.labels = [...g.querySelectorAll('.lyr,.od')];
      if (sheet) {
        const cur = document.createElementNS(NS, 'g');
        cur.setAttribute('class', 'cursor');
        cur.setAttribute('visibility', 'hidden');
        const band = document.createElementNS(NS, 'rect');
        band.setAttribute('x', -6); band.setAttribute('y', STAFF_TOP - 10);
        band.setAttribute('width', 12); band.setAttribute('height', Math.max(20, cutY - (STAFF_TOP - 10)));
        band.setAttribute('rx', 3); band.setAttribute('class', 'cursor-band');
        const needle = document.createElementNS(NS, 'line');
        needle.setAttribute('x1', 0); needle.setAttribute('x2', 0);
        needle.setAttribute('y1', STAFF_TOP - 10); needle.setAttribute('y2', cutY);
        needle.setAttribute('class', 'cursor-line');
        const tip = document.createElementNS(NS, 'polygon');
        tip.setAttribute('points', '-4,' + (STAFF_TOP - 15) + ' 4,' + (STAFF_TOP - 15) + ' 0,' + (STAFF_TOP - 9));
        tip.setAttribute('class', 'cursor-tip');
        cur.append(band, needle, tip);
        cursorAnchor.appendChild(cur);
        row.cursor = cur;
      }
    }
    return PAD + cutY;
  }

  function applyScale() {
    if (!S.width || !S.height) return;
    if (isSheet()) {
      S.sc = Math.min(1.35, $('#wrap').clientWidth/S.width) * S.scale;
      $('#score').setAttribute('width', S.width*S.sc);
      $('#score').setAttribute('height', S.height*S.sc);
      $('#stage').style.height = '';
      return;
    }
    const cw = $('#stage').clientWidth;
    const base = cw < 380 ? 0.68 : (cw < 560 ? 0.78 : 1);
    S.sc = base * S.scale;
    const svg = $('#score');
    svg.setAttribute('width', S.width * S.sc);
    svg.setAttribute('height', S.height * S.sc);
    const stageH = Math.round(S.height * S.sc + 18);
    $('#stage').style.height = stageH + 'px';
    const line = $('#line');
    if (line && S.scrollCutY) {
      const topPad = Math.max(0, Math.round((stageH - S.height * S.sc) / 2));
      line.style.top = topPad + 'px';
      line.style.height = Math.max(36, Math.round(S.scrollCutY * S.sc)) + 'px';
      line.style.bottom = 'auto';
    }
  }

  function audioBeatNow() {
    if (!S.playing || !S.ctx || S.loading) return S.startBeat;
    return S.startBeat + (S.ctx.currentTime - S.startCtx) * S.bpm / 60;
  }

  function beatNow() {
    if (!S.playing || !S.ctx || S.loading) return S.startBeat;
    const ctx = S.ctx;
    const lat = (ctx.outputLatency || ctx.baseLatency || 0) + S.syncMs / 1000;
    return S.startBeat + Math.max(0, ctx.currentTime - S.startCtx - lat) * S.bpm / 60;
  }

  function render() {
    if (!S.rows || !S.rows.length) return;
    const beat = Math.max(0, Math.min(S.totalBeats, S.counting ? S.startBeat : beatNow()));
    const row = S.rows.find(r => r.bars[r.bars.length-1].end > beat) || S.rows[S.rows.length-1];
    const bar = row.bars.find(b => b.end > beat) || row.bars[row.bars.length-1];
    if (isSheet()) {
      if (S.followRow !== row) {
        S.followRow?.cursor?.setAttribute('visibility','hidden');
        row.cursor.setAttribute('visibility','visible');
        if (S.playing || beat > 0) row.el.scrollIntoView({block:'center',behavior:'smooth'});
        S.followRow = row;
      }
      row.cursor.setAttribute('transform','translate('+position(bar,beat)+' 0)');
      $('#score').style.transform = '';
    } else {
      S.off = V * beat * S.sc;
      $('#line').style.left = (XL * S.sc) + 'px';
      $('#score').style.transform = 'translate3d(' + (-S.off) + 'px,0,0)';

    }
    if (S.mask === 'reveal' && (S.revealBeat !== beat || S.curIndex === -2)) {
      if (!S.revealInit || beat < S.revealBeat || S.notes[S.revealNext]?.s <= beat) {
        for(const r of S.rows) for(const el of r.labels)
          el.classList.toggle('future', S.notes[+el.dataset.i].s > beat);
        S.revealNext = S.notes.findIndex(n => n.s > beat);
        S.revealInit = true;
      }
      S.revealBeat = beat;
    }
    paintAt(beat);
    renderProgress(beat);
    $('#tlabel').textContent = fmtTime(Math.max(0, beat));
  }

  function buildProgress() {
    const ticks = $('#progTicks'), flags = $('#progFlags'), loopEl = $('#progLoop'), btn = $('#progFlagBtn');
    if (!ticks || !S.totalBeats) return;
    const totalBars = Math.max(1, Math.ceil(S.totalBeats / S.bpb));
    ticks.replaceChildren();
    for (let i = 1; i < totalBars; i++) {
      const t = document.createElement('span');
      t.className = 'ptick';
      t.style.left = ((i * S.bpb / S.totalBeats) * 100).toFixed(3) + '%';
      ticks.appendChild(t);
    }
    if (flags) {
      flags.replaceChildren();
      const list = getFlags().filter(b => b >= 0 && b < totalBars);
      for (const b of list) {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'pflag';
        pin.style.left = (((b + 0.5) * S.bpb / S.totalBeats) * 100).toFixed(3) + '%';
        pin.title = '跳转到第 ' + (b + 1) + ' 易错小节';
        pin.setAttribute('aria-label', pin.title);
        pin.addEventListener('click', e => {
          e.stopPropagation();
          seekBeat(b * S.bpb);
        });
        flags.appendChild(pin);
      }
      if (btn) {
        btn.hidden = list.length === 0;
        btn.textContent = '易错 ' + list.length + ' · 跳转';
      }
    }
    if (loopEl) {
      if (S.loopA != null && S.loopB != null) {
        const l = (S.loopA * S.bpb / S.totalBeats) * 100;
        const r = (loopEnd() / S.totalBeats) * 100;
        loopEl.hidden = false;
        loopEl.style.left = l.toFixed(3) + '%';
        loopEl.style.width = Math.max(1, r - l).toFixed(3) + '%';
      } else {
        loopEl.hidden = true;
      }
    }
  }

  function renderProgress(beat) {
    const fill = $('#progFill'), thumb = $('#progThumb'), meta = $('#progMeta');
    if (!fill || !S.totalBeats) return;
    const pct = Math.max(0, Math.min(100, (beat / S.totalBeats) * 100));
    const track = $('#progRail');
    if (track) {
      track.setAttribute('aria-valuemax',String(S.totalBeats));
      track.setAttribute('aria-valuenow',beat.toFixed(2));
      track.setAttribute('aria-valuetext','第 ' + Math.min(S.piece.bars,Math.floor(beat/S.bpb)+1)+' 小节');
    }
    fill.style.width = pct.toFixed(2) + '%';
    if (thumb) thumb.style.left = pct.toFixed(2) + '%';
    if (meta) {
      const totalBars = Math.max(1, Math.ceil(S.totalBeats / S.bpb));
      const curBar = Math.min(totalBars, Math.floor(Math.max(0, beat) / S.bpb) + 1);
      meta.textContent = window.innerWidth < 520
        ? (curBar + '/' + totalBars + ' 小节')
        : ('第 ' + curBar + ' / ' + totalBars + ' 小节');
    }
  }

  /** 把某一拍对应的音符整身点亮：符头、符干、符杠、符尾、加线、附点、变音记号、唱名，并同步小钢琴亮键 */
  function paintAt(beat) {
    const idx = S.wait && !S.waitDone && S.notes[S.waitIdx]
      ? S.waitIdx
      : S.notes.findIndex(n => beat >= n.s - 1e-3 && beat < n.s + Math.max(n.d, 1e-3));
    if (idx === S.curIndex) return;
    S.curIndex = idx;
    const rawMidi = idx >= 0 ? S.notes[idx].p : null;
    const nextMidi = S.exam || window.PitchMeter?.assessing() || (S.wait && (!S.waitHint || S.waitDone)) ? null : rawMidi;
    if (nextMidi !== S.activeMidi) {
      S.activeMidi = nextMidi;
      notifyState();
    }
    const svg = $('#score');
    svg.querySelectorAll('.on').forEach(e => e.classList.remove('on'));
    if (idx < 0) return;
    svg.querySelectorAll('[data-i="' + idx + '"]').forEach(el => el.classList.add('on'));
    keepNoteVisible();
  }

  // A short landscape viewport may show only the whitespace above the first staff.
  function keepNoteVisible() {
    if (!isSheet() || !document.body.classList.contains('ui-mobile')) return;
    const wrap = $('#wrap');
    if (wrap.clientHeight >= 150) return;
    const note = S.followRow?.el.querySelector('.nh.on') || $('#score .nh.on');
    if (!note) return;
    const box = note.getBoundingClientRect(), view = wrap.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) {
      wrap.scrollTop += (box.top + box.bottom - view.top - view.bottom)/2;
    }
  }

  function fmtTime(beat) {
    const sec = beat * 60 / S.bpm, m = Math.floor(sec / 60), s = sec - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  /* ---------------- 音频 ---------------- */
  const KITS = {};
  const SAMPLE_VERSION = '20261211v16';
  let audioWarmed = false;

  function ensureCtx() {
    if (!S.ctx) S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    return S.ctx;
  }

  function resumeAudio(ctx) {
    return ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => {});
  }

  function getKit(voice) {
    return KITS[voice] ||= { bufs: new Map(), list: [], complete: false,
      pending: new Map(), queue: [], active: 0 };
  }

  function unpackKit({ format, entries, meta, peaks }) {
    if (!['mp3', 'wav'].includes(format) || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
      throw new Error('Invalid sample pack index');
    }
    const samples = new Map();
    for (const [key, encoded] of Object.entries(entries)) {
      const p = Number(key);
      if (!Number.isInteger(p) || p < 0 || p > 127 || String(p) !== key || typeof encoded !== 'string' || !encoded) {
        throw new Error('Invalid sample pack entry: ' + key);
      }
      samples.set(p, encoded);
    }
    if (!samples.size) throw new Error('Empty sample pack');
    return { format, samples, meta, peaks, pitches: [...samples.keys()].sort((a, b) => a - b) };
  }

  function prefetchKit(voice) {
    const kit = getKit(voice);
    if (kit.packed) return Promise.resolve(kit.packed);
    return kit.fetching ||= fetch('samples/' + voice + '.json?v=' + SAMPLE_VERSION)
      .then(async response => {
        if (response.status !== 200) return null;
        return kit.packed = unpackKit(await response.json());
      })
      .catch(() => null)
      .finally(() => { kit.fetching = null; });
  }

  function decodeSample(encoded) {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  function pumpDecodes(kit, ctx) {
    while (kit.active < 6 && kit.queue.length) {
      const { pitch, done } = kit.queue.shift();
      const { samples, format, meta, peaks, pitches } = kit.packed;
      kit.active++;
      (async () => {
        try {
          const buffer = await ctx.decodeAudioData(decodeSample(samples.get(pitch)));
          const values = meta?.[pitch];
          PracticeAudio.rememberSample(buffer,
            Array.isArray(values) && values.length === 3 && values.every(Number.isFinite)
              ? values : null, format, peaks?.[pitch]);
          kit.bufs.set(pitch, buffer);
          kit.list = pitches.filter(p => kit.bufs.has(p));
          kit.complete = kit.list.length === pitches.length;
        } catch (e) {
          // A bad sample must not prevent the other pitches from playing.
        } finally {
          kit.active--;
          kit.pending.delete(pitch);
          done();
          pumpDecodes(kit, ctx);
        }
      })();
    }
  }

  function decodePitches(kit, ctx, pitches) {
    const work = pitches.map(pitch => {
      if (kit.bufs.has(pitch)) return;
      if (!kit.pending.has(pitch)) {
        const promise = new Promise(done => kit.queue.push({ pitch, done }));
        kit.pending.set(pitch, promise);
      }
      return kit.pending.get(pitch);
    });
    pumpDecodes(kit, ctx);
    return Promise.all(work);
  }

  async function finishKit(kit, ctx) {
    const remaining = kit.packed.pitches.filter(p => !kit.bufs.has(p) && !kit.pending.has(p));
    for (let i = 0; i < remaining.length; i += 2) {
      await new Promise(resolve => setTimeout(resolve, 0));
      await decodePitches(kit, ctx, remaining.slice(i, i + 2));
    }
  }

  // Keep the on-demand decoder for memory-constrained devices.
  const lightAudio = window.navigator?.connection?.saveData || window.navigator?.deviceMemory <= 4;
  async function loadKit(voice, priorityPitches) {
    const kit = getKit(voice);
    if (kit.complete) return kit;
    const packed = kit.packed || await prefetchKit(voice);
    if (!packed) return kit;
    const ctx = ensureCtx();
    if (!priorityPitches) {
      await decodePitches(kit, ctx, packed.pitches);
      return kit;
    }
    const priority = [...new Set([...priorityPitches].map(midi => samplePitch(voice, packed.pitches, midi)).filter(Number.isInteger))];
    await decodePitches(kit, ctx, priority);
    if (voice === 'jennifer') {
      for (const midi of priorityPitches) {
        if (pickVocalSample(kit.list, midi) != null) continue;
        const backups = packed.pitches.filter(p => !priority.includes(p) && p % 12 === ((midi-(S.doPc||0)+12)%12));
        await decodePitches(kit,ctx,backups);
      }
    }
    if (!lightAudio && !kit.complete) kit.background ||= finishKit(kit, ctx).finally(() => { kit.background = null; });
    return kit;
  }

  function currentPitches() {
    return new Set([60 + S.keyDoPc, ...S.notes.map(n => n.p)]);
  }

  function samplePitch(voice, list, midi) {
    return voice === 'piano' ? nearest(list, midi) : pickVocalSample(list, midi);
  }

  function hasPitches(voice, pitches) {
    const kit = KITS[voice];
    return kit?.packed && [...pitches].every(midi => kit.bufs.has(samplePitch(voice, kit.packed.pitches, midi)));
  }

  function voicesFor(voice) {
    return voice === 'both' ? ['piano', 'jennifer'] : [voice];
  }

  function warmCurrent() {
    const pitches = currentPitches();
    for (const voice of new Set(['piano', ...voicesFor(S.voice)])) void loadKit(voice, pitches);
  }

  function prepareAudio() {
    for (const voice of new Set(['piano', ...voicesFor(S.voice)])) void prefetchKit(voice);
    const prefetchVocal = () => { void prefetchKit('jennifer'); };
    if (!lightAudio) {
      if (window.requestIdleCallback) window.requestIdleCallback(prefetchVocal);
      else setTimeout(prefetchVocal, 0);
    }

    const gestures = ['pointerdown', 'keydown', 'pointerup'];
    const options = { once: true, passive: true, capture: true };
    function warm(event) {
      // Touch activation arrives on pointerup. Leave that listener armed.
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        window.addEventListener(event.type, warm, options);
        return;
      }
      for (const type of gestures) window.removeEventListener(type, warm, true);
      audioWarmed = true;
      const ctx = ensureCtx();
      void resumeAudio(ctx);
      buses ||= PracticeAudio.room(ctx, master());
      warmCurrent();
    }
    for (const type of gestures) window.addEventListener(type, warm, options);
  }

  function nearest(list, p) {
    let best = list[0], bd = 1e9;
    for (const q of list) { const d = Math.abs(q - p); if (d < bd) { bd = d; best = q; } }
    return best;
  }

  /* 固定唱名 / C 调直接按绝对音高取样（0 半音移调）；首调非 C 调按相对音级取对应唱名样本 */
  function pickVocalSample(list, midi, shift=0) {
    // Never substitute a different syllable just because its pitch is closer.
    const degPc = (((midi - (S.doPc || 0)) % 12) + 12) % 12;
    return nearest(list.filter(p => p % 12 === degPc), midi+shift);
  }

  let MG = null;
  function master() {
    if (!MG) { MG = S.ctx.createGain(); MG.gain.value = S.volume/100; MG.connect(S.ctx.destination); }
    return MG;
  }

  function pruneScheduled(now) {
    if (S.scheduled.length > 64) {
      S.scheduled = S.scheduled.filter(v => v.end > now);
    }
  }

  const STATS = { fired: 0, late: 0, worst: 0 };
  function endsPhrase(note) {
    const end = note.s + note.d;
    return note.d >= 2 && Math.abs(end - Math.round(end / S.bpb) * S.bpb) < 1e-4;
  }

  function fire(n, when, bpm = S.bpm) {
    const ctx = S.ctx;
    if (S.exam) return;
    const mic = window.PitchMeter;
    const singing = mic?.isActive();
    const shift = singing ? mic.guideShift() : 0;
    // Wait until the singer has established a key. Never transpose the
    // sample lookup itself: it encodes the syllable printed on the score.
    if (shift == null) return;
    const voice = singing ? 'jennifer' : S.voice;
    const durSec = Math.max(.035, Math.min(n.d, loopEnd()-n.s) * 60 / bpm);
    STATS.fired++;
    const dms = (when - ctx.currentTime) * 1000;
    if (dms < 0) { STATS.late++; STATS.worst = Math.min(STATS.worst, dms); }
    if (dms < -150) return;                       // 迟到太多就丢掉，避免一次性堆叠
    const t0 = Math.max(ctx.currentTime + 0.004, when);
    pruneScheduled(ctx.currentTime);
    const previous = S.notes[n.index - 1], next = S.notes[n.index + 1];
    const breathEnd = endsPhrase(n), breathBefore = previous && endsPhrase(previous);
    const joined = !breathEnd && next && next.s - n.s - n.d < .02 && next.s < loopEnd();
    const repeated = joined && next.p === n.p;
    const advance = breathBefore ? 0 : previous ? previous.d * 60 / bpm * .25 : .075;
    const incoming = Boolean(previous && !breathBefore && n.s > S.startBeat &&
      n.s - previous.s - previous.d < .02 && previous.p !== n.p);
    let nextPre = 0;
    if (joined && voice !== 'piano' && KITS.jennifer?.list.length) {
      const kit = KITS.jennifer, pitch = pickVocalSample(kit.list, next.p,shift);
      if (pitch != null) nextPre = PracticeAudio.preRoll(kit.bufs.get(pitch), 2 ** ((next.p+shift-pitch)/12), durSec*.25);
    }
    const tail = breathEnd ? -.045 : joined ? (repeated ? -nextPre-.024 : .048) : 0;
    emit(n.p, t0, durSec, voice, advance, tail, S.scheduled, { incoming, nextPre, breathEnd, singing, shift });
  }

  let buses;
  function needsFallback(midi) {
    return pickVocalSample(KITS.jennifer?.list || [], midi) == null;
  }
  function mixLevels(voice) {
    if (voice === 'piano') return { vocal: 0, piano: .9 };
    if (voice === 'jennifer') return { vocal: .85, piano: 0 };
    const t = Math.max(0, Math.min(1, S.mix / 100));
    return { vocal: .85*t, piano: .9*(1-t) };
  }
  function emit(midi, at, duration, voice, advance, tail, events, blend) {
    buses ||= PracticeAudio.room(S.ctx, master());
    let played = false;
    function layer(kit, vocal, level) {
      if (!kit?.list.length || !(level > 0)) return;
      const pitch = vocal ? pickVocalSample(kit.list, midi, blend?.shift) : nearest(kit.list, midi);
      if (pitch == null) return;
      const rate = 2 ** ((midi + (blend?.shift || 0) - pitch) / 12);
      const event = PracticeAudio.sound(S.ctx, vocal ? buses.vocal : buses.piano,
        kit.bufs.get(pitch), rate, level, at, duration, vocal, advance, vocal || blend?.breathEnd ? tail : .12, blend);
      events.push(event);
      played = true;
    }
    const levels = mixLevels(voice);
    if (voice !== 'piano') layer(KITS.jennifer, true, levels.vocal);
    if (!blend?.singing && (voice !== 'jennifer' || !played)) layer(KITS.piano, false, played ? levels.piano : .9);
    return played;
  }

  function resetDone(fromBeat) {
    S.nextPass = null;
    for (const n of S.notes) n._done = n.s + n.d <= fromBeat + 1e-6;
  }

  /* 节拍器：每拍一下，小节第一拍加重，纳入 S.scheduled 以便暂停/拖动时立即停音 */
  function metroClick(at, accent) {
    const ctx = S.ctx;
    if (!ctx) return;
    const t = Math.max(ctx.currentTime + 0.004, at);
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(accent ? 1568 : 1046, t);
    const peak = accent ? 0.30 : 0.15;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    o.connect(g); g.connect(master());
    o.start(t); o.stop(t + 0.09);
    S.scheduled.push({ src: o, g, end: t + 0.1 });
  }

  function stopSched() {
    if (S.schedTimer) { clearInterval(S.schedTimer); S.schedTimer = 0; }
  }

  function setPlayButton(playing, loading = false) {
    for (const button of [$('#play'), $('#mPlay')]) {
      if (!button) continue;
      button.textContent = playing ? '\u2016' : '\u25B6';
      button.classList.toggle('loading', loading);
      button.setAttribute('aria-busy', String(loading));
    }
  }

  async function play(withCount = true) {
    if (S.playing) return;
    if (S.wait) $('#waitExit').click();
    stopPreviews();
    S.loading = true;
    const seq = ++S.playSeq;
    const ctx = ensureCtx();
    // 先占位，防止连点两次开两条时间线（会出现两个声音同时响）
    S.playing = true;
    S.followRow?.cursor?.setAttribute('visibility','hidden'); S.followRow = null;
    const freeKey = !!window.PitchMeter?.freeKey();
    const singing = !!window.PitchMeter?.isActive();
    const silent = S.exam || (singing && !window.PitchMeter.guideEnabled());
    const voice = singing ? 'jennifer' : S.voice;
    const need = silent ? [] : voicesFor(voice), pitches = currentPitches();
    if (!freeKey && withCount && S.countIn && !need.includes('piano')) need.push('piano');
    setPlayButton(true, ctx.state !== 'running' || need.some(v => !hasPitches(v, pitches)));
    const resumed = resumeAudio(ctx);
    await Promise.all(need.map(v => loadKit(v, pitches)));
    if (seq !== S.playSeq || !S.playing) return;
    const noVocal = !silent && voice !== 'piano' && (voice !== 'both' || S.mix>0) && [...pitches].some(needsFallback);
    if (noVocal && !singing && voice === 'jennifer') await loadKit('piano', pitches);
    if (seq !== S.playSeq || !S.playing) return;
    await resumed;
    if (seq !== S.playSeq || !S.playing) return;
    const noPiano = !KITS.piano?.list.length;
    if (ctx.state !== 'running') {
      pause();
      notice('音频暂停，请再次点播放恢复');
      return;
    }
    if (!singing && !silent && noPiano && (voice === 'piano' || noVocal || (voice==='both' && !S.mix))) {
      pause();
      notice('音源未就绪，请检查网络并重新播放');
      return;
    }
    notice(silent ? '' : singing && noVocal ? '部分唱名采样不可用，对应音将静音' : noVocal ? '部分人声不可用，已用钢琴替代' :
      noPiano && voice==='both' ? '钢琴不可用，当前仅播放人声' : '');
    S.loading = false;
    if (S.loopB != null && (S.startBeat < S.loopA*S.bpb || S.startBeat >= loopEnd())) S.startBeat = S.loopA*S.bpb;
    S.fullPass = S.loopA != null && S.startBeat === S.loopA*S.bpb;
    S.startCtx = ctx.currentTime + 0.05;
    S.counting = withCount && S.countIn;
    if (S.counting) {
      const period = 60/S.bpm;
      for(let i=0;i<S.bpb;i++) metroClick(S.startCtx+i*period,i===0);
      if (!freeKey) emit(60+S.keyDoPc,S.startCtx,Math.min(.35,period*.7),'piano',0,0,S.scheduled);
      S.startCtx += S.bpb*period;
    }
    S.startBeat = Math.min(S.startBeat, S.totalBeats);
    S.metroNext = null;
    resetDone(S.startBeat);
    S.playing = true;
    setPlayButton(true);
    stopSched();
    scheduleTick();
    S.schedTimer = setInterval(scheduleTick, 25);
    cancelAnimationFrame(S.raf);
    S.raf = requestAnimationFrame(renderTick);
  }

  function stopEvents(events) {
    const now = S.ctx?.currentTime ?? 0;
    for (const v of events) {
      if (v.end <= now) continue;
      try {
        const gain = v.g.gain;
        if (gain.cancelAndHoldAtTime) {
          gain.cancelAndHoldAtTime(now);
        } else {
          const value = gain.value;
          gain.cancelScheduledValues(now);
          gain.setValueAtTime(value, now);
        }
        gain.linearRampToValueAtTime(0.0001, now + 0.025);
      } catch (e) { }
      try { v.src.stop(Math.min(now + .03, v.end + .005)); } catch {}
    }
    events.length = 0;
  }

  function stopAudio() {
    stopEvents(S.scheduled);
  }

  function stopPreviews() {
    S.previewSeq++;
    stopEvents(S.previews);
  }

  function pause() {
    window.PitchMeter?.interruptRank();
    const b = S.counting || S.loading ? S.startBeat : Math.max(0, Math.min(beatNow(), S.totalBeats));
    S.loading = S.counting = false; $('#countBadge').textContent = '';
    S.playSeq++;
    S.playing = false;
    S.startBeat = b;
    stopSched();
    stopAudio();
    cancelAnimationFrame(S.raf);
    setPlayButton(false);
    render();
  }

  function seekBeat(b, fromWait = false) {
    if (!Number.isFinite(b)) return;
    if (!fromWait) window.PitchMeter?.interruptRank();
    if (S.loading || S.counting) pause();
    if (S.loopB != null && (b < S.loopA*S.bpb || b >= loopEnd())) b = S.loopA*S.bpb;
    S.fullPass = b === S.loopA*S.bpb;
    S.startBeat = Math.max(0, Math.min(S.totalBeats, b));
    if (S.wait && !fromWait) { resetWait(false); return; }
    if (!fromWait && !S.wait && S.startBeat === (S.loopA ?? 0)*S.bpb) window.PitchMeter?.beginRound();
    S.metroNext = null;
    resetDone(S.startBeat);
    if (S.playing) {
      stopAudio();
      S.startCtx = S.ctx.currentTime + 0.05;
      scheduleTick();
    }
    render();
  }

  /* 独立于 rAF 的 25ms 音频排程器：浏览器切后台标签页也不会中断播放 */
  function scheduleTick() {
    if (!S.playing) return;
    if (S.ctx && S.ctx.state !== 'running') {
      S.ctx.resume().catch(() => { });
      return;
    }
    let audioBeat = audioBeatNow();
    if (S.counting) {
      const remain = (S.startCtx-S.ctx.currentTime)*S.bpm/60;
      $('#countBadge').textContent = remain > 0 ? String(Math.max(1,S.bpb-Math.ceil(remain)+1)) : '';
      if (remain <= 0) S.counting = false;
    }
    // Queue the next downbeat on the audio clock before the polling timer crosses B.
    if (S.loopB != null) {
      const boundary = S.startCtx + (loopEnd() - S.startBeat) * 60 / S.bpm;
      const secondsLeft = boundary - S.ctx.currentTime;
      const firstBeat = S.loopA * S.bpb;
      if (!S.nextPass && secondsLeft <= .12) {
        const faster = S.fullPass && S.faster && S.bpm < S.piece.bpm;
        const bpm = faster ? Math.min(S.bpm + 5, S.piece.bpm, 240) : S.bpm;
        const notes = S.notes.filter(n => n.s + n.d > firstBeat && n.s < loopEnd() &&
          (n.s - firstBeat) * 60 / bpm < .12);
        // A new free-key loop has no tuning yet. Never queue the old guide.
        if (!window.PitchMeter?.freeKey()) {
          for (const n of notes) {
            const part = noteSegment(n, firstBeat, loopEnd());
            fire(part, boundary + (part.s - firstBeat) * 60 / bpm, bpm);
          }
        }
        if (S.metro) metroClick(boundary, true);
        S.nextPass = { bpm, notes, clicked: S.metro };
      }
      if (secondsLeft <= 0) {
        const pass = S.nextPass;
        S.bpm = pass.bpm;
        S.startCtx = boundary;
        S.startBeat = firstBeat;
        window.PitchMeter?.beginRound();
        resetDone(firstBeat);
        pass.notes.forEach(n => { n._done = true; });
        S.metroNext = firstBeat + Number(pass.clicked);
        S.fullPass = true;
        audioBeat = audioBeatNow();
        syncHud();
      }
    }
    const until = audioBeat + 0.3 * S.bpm / 60;
    if (S.metro && !window.PitchMeter?.assessing()) {
      if (S.metroNext === null || S.metroNext < audioBeat - 0.05) {
        S.metroNext = Math.ceil(Math.max(S.startBeat, audioBeat) - 1e-6);
      }
      while (S.metroNext <= until + 1e-6 && S.metroNext < loopEnd() - 1e-6) {
        const at = S.startCtx + (S.metroNext - S.startBeat) * 60 / S.bpm;
        metroClick(at, Math.round(S.metroNext) % S.bpb === 0);
        S.metroNext++;
      }
    }
    for (const n of S.notes) {
      if (n._done || n.s >= loopEnd() || n.s > until) continue;
      if (n.s < S.startBeat - 1e-6) {
        // A seek or tempo change cancelled this sustained event. Play only its remainder.
        n._done = true;
        const remaining = n.s + n.d - S.startBeat;
        if (remaining > 1e-6) fire({ ...n, s:S.startBeat, d:remaining }, S.startCtx);
        continue;
      }
      if (n.s + n.d < audioBeat - 0.02) { n._done = true; continue; }
      if (n.s < audioBeat - 0.10 && Math.abs(n.s - S.startBeat) > 0.12) { n._done = true; continue; }
      n._done = true;
      fire(n, S.startCtx + (n.s - S.startBeat) * 60 / S.bpm);
    }
    const tailReady = () => {
      if (!window.PitchMeter?.assessing?.()) return audioBeat >= S.totalBeats && beatNow() >= S.totalBeats;
      const tail = Math.min(6, Math.max(1.5, S.totalBeats * 0.08));
      const nowBeat = beatNow();
      if (nowBeat >= S.totalBeats + tail && audioBeat >= S.totalBeats + tail) return true;
      return nowBeat >= S.totalBeats + 0.45 && audioBeat >= S.totalBeats + 0.45 && !!window.PitchMeter?.tailSilent?.();
    };
    if (tailReady()) {
      S.playSeq++;
      S.playing = false;
      S.startBeat = S.totalBeats;
      stopSched();
      cancelAnimationFrame(S.raf);
      setPlayButton(false);
      render();
      notifyPlayEnd();
    }
  }

  function renderTick() {
    if (!S.playing) return;
    render();
    if (S.loopB == null && beatNow() >= S.totalBeats && audioBeatNow() >= S.totalBeats) {
      const assessing = !!window.PitchMeter?.assessing?.();
      const tail = assessing ? Math.min(6, Math.max(1.5, S.totalBeats * 0.08)) : 0;
      const done = !assessing || beatNow() >= S.totalBeats + tail ||
        (beatNow() >= S.totalBeats + 0.45 && !!window.PitchMeter?.tailSilent?.());
      if (done) {
        scheduleTick();
        return;
      }
    }
    S.raf = requestAnimationFrame(renderTick);
  }

  /* ---------------- 界面 ---------------- */
  function speedText(bpm) {
    if (isSheet()) return (bpm / S.piece.bpm).toFixed(2)+'×';
    const ratio = S.piece && S.piece.bpm ? (bpm / S.piece.bpm).toFixed(2) + '\u00d7 \u00b7 ' : '';
    return ratio + Math.round(V * bpm / 60) + ' px/s';
  }

  function syncPresets() {
    if (!S.piece) return;
    document.querySelectorAll('#presets button[data-rate]').forEach(b => {
      const target = Math.max(30, Math.min(240, Math.round(S.piece.bpm * (+b.dataset.rate))));
      b.classList.toggle('on', Math.abs(S.bpm - target) <= 1);
    });
  }

  function syncMobileDock() {
    if (!S.piece) return;
    if ($('#mPieceText')) $('#mPieceText').textContent = S.piece.no + ' ' + S.piece.title;
    if ($('#mVoiceVal')) {
      $('#mVoiceVal').textContent = S.voice === 'piano' ? '钢琴' : (S.voice === 'jennifer' ? '人声' : '合奏');
    }
    if ($('#mSpeedVal')) $('#mSpeedVal').textContent = String(S.bpm);
    const ratio = S.piece.bpm ? (S.bpm / S.piece.bpm) : 1;
    if ($('#mSpeedSub')) {
      $('#mSpeedSub').textContent = Math.abs(S.bpm - S.piece.bpm) <= 1 ? '原速' : (ratio.toFixed(2) + '×');
    }
    if ($('#mSpeedHint')) {
      $('#mSpeedHint').textContent = '原速 ' + S.piece.bpm + ' · ' + ratio.toFixed(2) + '×';
    }
    if ($('#mMoreDot')) {
      $('#mMoreDot').hidden = !(S.loopB != null || S.selectLoop || S.wait || S.exam || S.metro);
    }
  }

  function syncHud() {
    const doneCnt = document.querySelectorAll('.mark[data-level="2"]').length;
    $('#mastered').textContent = '已掌握 ' + doneCnt + '/' + S.pieces.length;
    $('#title').textContent = S.piece.title;
    const subText = S.piece.no + ' \u00b7 ' + S.piece.meter + ' \u00b7 原速 ' + S.piece.bpm +
      ' \u00b7 ' + S.piece.noteCount + ' 音 \u00b7 ' + S.piece.bars + ' 小节' +
      (S.keyName ? ' \u00b7 ' + S.keyName + '\uff081=' + ['C','#C','D','bE','E','F','#F','G','bA','A','bB','B'][S.doPc] + '\uff09' : '');
    $('#sub').textContent = subText;
    $('#bpm').value = S.bpm;
    if ($('#bpmn')) $('#bpmn').value = S.bpm;
    $('#speed').textContent = speedText(S.bpm);
    if ($('#keyWrap')) $('#keyWrap').hidden = S.labelMode !== 'key';
    if ($('#zoomReset')) $('#zoomReset').textContent = Math.round(S.scale * 100) + '%';
    if ($('#syncbtn')) $('#syncbtn').textContent = S.syncMs ? ('校准 ' + (S.syncMs > 0 ? '+' : '') + S.syncMs + ' ms') : '音画校准';
    syncPresets();
    document.querySelectorAll('#seg button').forEach(b => b.classList.toggle('on', b.dataset.m === S.voice));
    document.querySelectorAll('#picks button').forEach(b => b.classList.toggle('on', b.dataset.no === String(S.piece.no)));
    const mixctl = $('#mixctl');
    if ($('#mMixRow')) $('#mMixRow').hidden = S.voice !== 'both';
    if (mixctl) {
      mixctl.hidden = S.voice !== 'both';
      if ($('#mix')) $('#mix').value = S.mix;
      if ($('#mixv')) $('#mixv').textContent = '人声 ' + S.mix + '%';
    }
    const examBar = $('#examBar');
    if (examBar) {
      examBar.hidden = !S.exam;
      if (S.exam) {
        $('#examInfo').textContent = '抽考第 ' + S.piece.no + ' 题《' + S.piece.title + '》 · ' +
          (S.mask === 'exam' ? '独立视唱' : '核对唱名') + ' · 原速 ' + S.piece.bpm;
        $('#examPeek').textContent = S.mask === 'exam' ? '核对唱名' : '隐藏唱名';
      }
    }
    syncMobileDock();
  }

  const PITCH_NAMES = ['C','bD','D','bE','E','F','#F','G','bA','A','bB','B'];

  function fillKeys() {
    const sel = $('#key');
    sel.innerHTML = PITCH_NAMES.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
    sel.value = String(S.keyDoPc);
    sel.addEventListener('change', () => {
      S.keyDoPc = +sel.value;
      // 主动改 1= 调号时自动切到首调模式，避免操作后毫无变化
      if (S.labelMode !== 'key') {
        S.labelMode = 'key';
        if ($('#mode')) $('#mode').value = 'key';
      }
      S.doPc = S.keyDoPc;
      try {
        const m = JSON.parse(localStorage.getItem('smf2.key') || '{}');
        if (S.piece) m[String(S.piece.no)] = S.keyDoPc;
        m.__mode = S.labelMode;
        localStorage.setItem('smf2.key', JSON.stringify(m));
      } catch (e) { }
      build(); syncHud(); render(); notifyState();
      if (audioWarmed) warmCurrent();
    });
  }

  function updateLoop() {
    const active = S.loopB != null;
    $('#loop').textContent = active ? '循环 '+(S.loopA+1)+'–'+(S.loopB+1)+' ×' :
      S.selectLoop ? (S.loopA == null ? '选起始小节' : '选结束小节') : '循环';
    $('#loop').setAttribute('aria-pressed',String(active || S.selectLoop));
    $('#score').classList.toggle('picking-loop', !!S.selectLoop);
    const loopBar = $('#loopBar'), loopHint = $('#loopHint');
    if (loopBar) {
      loopBar.hidden = !S.selectLoop;
      if (S.selectLoop && loopHint) {
        loopHint.textContent = S.loopA == null
          ? '请点选起始小节（点同一小节两次可单小节循环）'
          : ('已选第 ' + (S.loopA + 1) + ' 小节为起点，请继续点击结束小节');
      }
    }
    if (!active) S.faster = false;
    const fbtn = $('#faster');
    if (fbtn) {
      fbtn.hidden = !active;
      fbtn.disabled = !active;
      fbtn.setAttribute('aria-pressed', String(active && S.faster));
    }
    const hi = S.loopB ?? S.loopA;
    for(const row of S.rows) for(const bar of row.bars) {
      const sel = S.loopA != null && bar.i >= S.loopA && bar.i <= hi;
      bar.area.classList.toggle('selected', sel);
      if (bar.edgeL) bar.edgeL.setAttribute('visibility', sel && bar.i === S.loopA ? 'visible' : 'hidden');
      if (bar.edgeR) bar.edgeR.setAttribute('visibility', sel && bar.i === hi ? 'visible' : 'hidden');
    }
    buildProgress();
    syncMobileDock();
  }

  function selectBar(bar) {
    if (S.loopA == null) {
      S.loopA = bar.i;
    } else {
      S.loopB = Math.max(S.loopA, bar.i);
      S.loopA = Math.min(S.loopA, bar.i);
      S.selectLoop = false;
      seekBeat(S.loopA * S.bpb);
    }
    updateLoop();
  }

  function scorePoint(event) {
    const svg = $('#score'), point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    const p = point.matrixTransform(svg.getScreenCTM().inverse());
    const row = S.rows.find(r => p.y < r.top+r.height) || S.rows[S.rows.length-1];
    const bar = row.bars.find(b => p.x < b.x + b.width) || row.bars[row.bars.length-1];
    const beat = bar.anchors ? interpolate(bar.anchors, p.x, 'x', 'b')
      : Math.max(bar.start, Math.min(bar.end, (p.x - XL) / V));
    return {bar,beat};
  }

  function restorePreferences() {
    const prev = S.examPrev;
    S.exam = false;
    S.examPrev = null;
    if (prev) {
      S.mask = prev.mask;
      S.countIn = prev.countIn;
      $('#maskMode').value = S.mask;
      $('#countIn').setAttribute('aria-pressed', String(S.countIn));
    }
    return prev;
  }

  function wirePractice() {
    const views = [...document.querySelectorAll('[data-view]')];
    const paintViews = () => views.forEach(b => b.setAttribute('aria-pressed',String(b.dataset.view===S.view)));
    views.forEach(b => b.onclick = () => {
      S.view = b.dataset.view; remember('view',S.view);
      $('#wrap').scrollTo(0,0);
      paintViews(); build(); syncHud(); render();
    });
    paintViews();
    $('#maskMode').value = S.mask;
    $('#maskMode').onchange = e => {
      S.mask = e.target.value; if (!S.exam) remember('mask',S.mask); build(); syncHud(); render();
    };
    const count = $('#countIn');
    count.setAttribute('aria-pressed',String(S.countIn));
    count.onclick = () => {
      S.countIn = !S.countIn; if (!S.exam) remember('count',S.countIn?'1':'0');
      count.setAttribute('aria-pressed',String(S.countIn));
    };
    $('#loop').onclick = () => {
      if (S.playing) pause();
      S.selectLoop = !S.selectLoop && S.loopB == null;
      S.loopA = S.loopB = null; updateLoop();
      if (S.wait) resetWait(true); else window.PitchMeter?.beginRound();
    };
    if ($('#loopCancel')) {
      $('#loopCancel').onclick = () => {
        S.selectLoop = false; S.loopA = S.loopB = null; updateLoop();
      };
    }
    function stepPiece(delta) {
      if (!S.pieces?.length || !S.piece) return;
      const idx = S.pieces.findIndex(p => p.no === S.piece.no);
      const next = S.pieces[(idx + delta + S.pieces.length) % S.pieces.length];
      if (!next) return;
      const url = new URL(location.href);
      url.searchParams.set('p', next.no);
      history.replaceState(null, '', url);
      load(next.no);
    }
    window._stepPiece = stepPiece;
    if ($('#prevPiece')) $('#prevPiece').onclick = () => stepPiece(-1);
    if ($('#nextPiece')) $('#nextPiece').onclick = () => stepPiece(1);
    if ($('#restart')) {
      $('#restart').onclick = () => {
        if (S.wait) { resetWait(true); return; }
        const target = S.loopA != null ? S.loopA * S.bpb : 0;
        seekBeat(target);
      };
    }
    const fasterBtn = $('#faster');
    if (fasterBtn) {
      fasterBtn.onclick = () => {
        if (fasterBtn.disabled) return;
        S.faster = !S.faster;
        fasterBtn.setAttribute('aria-pressed', String(S.faster));
      };
    }

    // 全局小节进度条：点击/拖动跳转 + 易错小节轮跳
    const progTrack = $('#progTrack');
    if (progTrack) {
      let scrubbing = false, wasRun = false;
      const beatAtClientX = clientX => {
        const r = progTrack.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
        return frac * S.totalBeats;
      };
      progTrack.addEventListener('pointerdown', e => {
        if (e.target.closest?.('.pflag')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        scrubbing = true;
        wasRun = S.playing && !S.counting && !S.loading;
        if (S.playing) pause();
        try { progTrack.setPointerCapture(e.pointerId); } catch {}
        seekBeat(beatAtClientX(e.clientX));
      });
      progTrack.addEventListener('pointermove', e => {
        if (!scrubbing) return;
        e.preventDefault();
        seekBeat(beatAtClientX(e.clientX));
      });
      const endScrub = () => {
        if (!scrubbing) return;
        scrubbing = false;
        if (wasRun) { resetDone(S.startBeat); play(false); }
      };
      progTrack.addEventListener('pointerup', endScrub);
      progTrack.addEventListener('pointercancel', endScrub);
    }
    const flagBtn = $('#progFlagBtn');
    if (flagBtn) {
      flagBtn.onclick = () => {
        const list = getFlags();
        if (!list.length) return;
        const curBeat = S.playing ? beatNow() : S.startBeat;
        const nextBar = list.find(b => b * S.bpb > curBeat + 0.05) ?? list[0];
        seekBeat(nextBar * S.bpb);
      };
    }

    // 随机抽考模式：优先抽未练 → 练习中 → 全部，一键进入纯谱模考 + 预备拍 + 原速
    function drawExamPiece() {
      const levels = new Map();
      document.querySelectorAll('#picks .pick').forEach(p => {
        const no = p.querySelector('button[data-no]')?.dataset.no;
        const lv = Number(p.querySelector('.mark')?.dataset.level || 0);
        if (no) levels.set(no, lv);
      });
      const unpracticed = S.pieces.filter(p => (levels.get(p.no) || 0) === 0);
      const learning = S.pieces.filter(p => (levels.get(p.no) || 0) === 1);
      let pool = unpracticed.length ? unpracticed : (learning.length ? learning : S.pieces);
      if (pool.length > 1 && S.piece) {
        const filtered = pool.filter(p => p.no !== S.piece.no);
        if (filtered.length) pool = filtered;
      }
      return pool[Math.floor(Math.random() * pool.length)] || S.pieces[0];
    }
    function startExam() {
      exitWait();
      if (!S.exam) {
        S.examPrev = { no:S.piece.no, beat:beatNow(), mask:S.mask, countIn:S.countIn, bpm:S.bpm,
          loopA:S.loopA, loopB:S.loopB, faster:S.faster };
      }
      const chosen = drawExamPiece();
      S.exam = true;
      S.mask = 'exam';
      S.countIn = true;
      $('#maskMode').value = S.mask;
      count.setAttribute('aria-pressed', 'true');
      const url = new URL(location.href);
      url.searchParams.set('p', chosen.no);
      history.replaceState(null, '', url);
      load(chosen.no, { keepExam: true, examBpm: true });
    }
    function exitExam() {
      if (!S.exam) return;
      const prev = restorePreferences();
      if (!prev) return;
      const url = new URL(location.href);
      url.searchParams.set('p',prev.no);
      history.replaceState(null,'',url);
      load(prev.no);
      Object.assign(S,{bpm:prev.bpm,loopA:prev.loopA,loopB:prev.loopB,faster:prev.faster});
      updateLoop(); syncHud(); seekBeat(prev.beat);
      window.PitchMeter?.beginRound();
    }
    if ($('#examBtn')) $('#examBtn').onclick = startExam;
    if ($('#examNext')) $('#examNext').onclick = startExam;
    if ($('#examExit')) $('#examExit').onclick = exitExam;
    if ($('#examPlay')) $('#examPlay').onclick = async () => {
      if (S.mask !== 'exam') { S.mask='exam'; $('#maskMode').value='exam'; build(); syncHud(); }
      S.bpm = S.piece.bpm;
      S.countIn = true;
      count.setAttribute('aria-pressed','true');
      syncHud();
      if (S.playing) pause();
      seekBeat(0);
      resetDone(0);
      await play(true);
    };
    if ($('#examPeek')) $('#examPeek').onclick = () => {
      if (!S.exam) return;
      if (S.playing) pause();
      S.mask = S.mask === 'exam' ? 'all' : 'exam';
      $('#maskMode').value = S.mask;
      build(); syncHud(); render();
    };

    // 等待模式（Wait Mode）：走到音符自动停住，弹对键或唱准音才推进
    const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const midiLabel = m => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
    function waitBounds() {
      const lo = loopStart(), hi = loopEnd();
      const inRange = n => n.s + n.d > lo && n.s < hi;
      let first = S.notes.findIndex(inRange);
      let last = -1;
      for (let i = S.notes.length - 1; i >= 0; i--) {
        if (inRange(S.notes[i])) { last = i; break; }
      }
      if (first < 0) first = 0;
      if (last < first) last = S.notes.length - 1;
      return { first, last };
    }
    function syncWaitBar(feedback = '', kind = '') {
      const bar = $('#waitBar'), btn = $('#waitBtn');
      if (btn) btn.setAttribute('aria-pressed', String(S.wait));
      if (!bar) return;
      bar.hidden = !S.wait;
      if (!S.wait) return;
      const hintBtn = $('#waitHintBtn');
      if (hintBtn) {
        hintBtn.textContent = S.waitHint ? '琴键提示：开' : '琴键提示：关';
        hintBtn.setAttribute('aria-pressed', String(S.waitHint));
      }
      const info = $('#waitInfo'), fb = $('#waitFb');
      const r = S.waitRange || waitBounds();
      const total = Math.max(1, r.last - r.first + 1);
      if (S.waitDone) {
        const {ok,first,skipped} = S.waitStats;
        const attempted = S.waitStats.attempted.size;
        if (info) info.textContent = '跟弹完成 · 已尝试 ' + attempted + '/' + total +
          ' · 跳过 ' + skipped + (attempted ? ' · 首答正确 ' + first + '/' + attempted +
          ' · 完成 ' + ok + '/' + total : ' · 暂无结果');
      } else {
        const cur = S.notes[S.waitIdx];
        const step = Math.max(1, S.waitIdx - r.first + 1);
        if (cur && info) {
          const sf = solfaOf(cur.p);
          const targetTxt = S.mask === 'exam' ? '请看五线谱弹唱' :
            window.PitchMeter?.freeKey() ? '唱 ' + sf.name : '目标 ' + sf.name + '（' + midiLabel(cur.p) + '）';
          info.textContent = '跟弹等待 · 第 ' + step + '/' + total + ' 音 · ' + targetTxt;
        }
      }
      if (fb) {
        fb.textContent = feedback;
        fb.dataset.kind = kind;
      }
    }
    window.SMF.waitMiss = index => {
      if (S.wait && !S.waitDone && S.notes[S.waitIdx]?.index === index) {
        S.waitStats.attempted.add(index);
        syncWaitBar('首次偏音，再唱一次', 'warn');
      }
    };
    window.SMF.refreshWaitLabel = () => { if (S.wait && !S.waitDone) syncWaitBar(); };
    function resetWait(fromStart = false) {
      if (!S.notes.length) return;
      S.waitRange = waitBounds();
      S.waitDone = false;
      S.waitStats = { ok:0, first:0, attempted:new Set(), skipped:0 };
      if (fromStart) {
        S.waitIdx = S.waitRange.first;
      } else {
        const curBeat = S.playing ? beatNow() : S.startBeat;
        const found = S.notes.findIndex((n, i) => i >= S.waitRange.first && i <= S.waitRange.last && n.s+n.d > curBeat + 1e-6);
        S.waitIdx = found >= 0 ? found : S.waitRange.first;
      }
      S.waitRange.first = S.waitIdx;
      window.PitchMeter?.beginRound();
      S.curIndex = -2;
      seekBeat(Math.max(loopStart(), S.notes[S.waitIdx].s), true);
      syncWaitBar('按小钢琴、电脑键盘或开麦唱准即可推进');
      notifyState();
    }
    window._resetWait = resetWait;
    function enterWait() {
      if (S.exam) exitExam();
      if (S.playing) pause();
      S.wait = true;
      resetWait(false);
      syncMobileDock();
      // 移动端进入跟弹时，若未开麦则临时展开小钢琴方便触键
      if (document.body.classList.contains('ui-mobile') && $('#micBtn')?.getAttribute('aria-pressed') !== 'true') {
        window.SMF_KB?.setTempOpen?.(true);
      }
    }
    function exitWait() {
      if (!S.wait) return;
      S.wait = false;
      S.waitDone = false;
      S.curIndex = -2;
      window.PitchMeter?.beginRound();
      syncWaitBar();
      syncMobileDock();
      window.SMF_KB?.setTempOpen?.(false);
      render();
      notifyState();
    }
    function advanceWait(msg, kind = 'ok') {
      const r = S.waitRange || waitBounds();
      if (S.waitIdx < r.last) {
        S.waitIdx++;
        S.curIndex = -2;
        seekBeat(S.notes[S.waitIdx].s, true);
        syncWaitBar(msg, kind);
      } else {
        S.waitDone = true;
        S.curIndex = -2;
        S.activeMidi = null;
        syncWaitBar(S.waitStats.skipped ? '可重练跳过的音' : '本段完成', 'ok');
        render();
        notifyPlayEnd();
        notifyState();
      }
    }
    window._handleWaitInput = (midi, opts = {}) => {
      if (!S.wait || S.waitDone || !S.notes[S.waitIdx]) return false;
      const target = S.notes[S.waitIdx];
      const match = opts.ignoreOctave
        ? (((midi - target.p) % 12) + 12) % 12 === 0
        : midi === target.p;
      if (match) {
        if (!S.waitStats.attempted.has(target.index)) S.waitStats.first++;
        S.waitStats.attempted.add(target.index);
        S.waitStats.ok++;
        advanceWait(opts.source === 'mic' ? '✓ 唱准命中' : '✓ 命中', 'ok');
        return true;
      }
      if (opts.source !== 'mic') {
        S.waitStats.attempted.add(target.index);
        const dir = midi < target.p ? '高一点 ↑' : '低一点 ↓';
        syncWaitBar('按了 ' + solfaOf(midi).name + ' · 目标应' + dir, 'warn');
      }
      return false;
    };
    if ($('#waitBtn')) $('#waitBtn').onclick = () => { if (S.wait) exitWait(); else enterWait(); };
    window._enterWait = enterWait;
    window._setMask = mode => {
      if (!['all', 'reveal', 'exam'].includes(mode)) return;
      S.mask = mode;
      remember('mask', S.mask);
      if ($('#maskMode')) $('#maskMode').value = mode;
      build(); syncHud(); render();
    };
    window._markMastered = () => {
      if (!S.piece) return;
      const btn = document.querySelector('#picks button[data-no="' + S.piece.no + '"]');
      const mark = btn?.parentElement?.querySelector('.mark');
      if (mark) {
        mark.dataset.level = '2';
        mark.textContent = '✓';
        mark.title = S.piece.title + ' · 已掌握';
        mark.setAttribute('aria-label', mark.title);
      }
      remember('progress.' + S.piece.no, 2);
      syncHud();
    };
    if ($('#waitExit')) $('#waitExit').onclick = exitWait;
    if ($('#waitRestart')) $('#waitRestart').onclick = () => resetWait(true);
    if ($('#waitSkip')) $('#waitSkip').onclick = () => { if (S.wait && !S.waitDone) { S.waitStats.skipped++; advanceWait('已跳过此音', ''); } };
    if ($('#waitHintBtn')) $('#waitHintBtn').onclick = () => {
      S.waitHint = !S.waitHint;
      S.curIndex = -2;
      paintAt(S.startBeat);
      syncWaitBar();
      notifyState();
    };

    const score = $('#score');
    function peek(event,visible) {
      if(S.mask !== 'reveal' || !event.target.hasAttribute('data-i')) return;
      score.querySelectorAll('[data-i="'+event.target.dataset.i+'"]').forEach(el => el.classList.toggle('peek',visible));
    }
    score.addEventListener('keydown', e => {
      const head = e.target.closest?.('.bar-head');
      if (!head || !['Enter',' '].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (S.selectLoop) selectBar({i:+head.dataset.bar});
      else toggleFlag(+head.dataset.bar);
    });
    score.onpointerover = e => peek(e,true);
    score.onpointerout = e => peek(e,false);
    score.onclick = e => {
      if (!isSheet()) return;
      const head = e.target.closest?.('.bar-head');
      if (head && !S.selectLoop) {
        e.stopPropagation();
        toggleFlag(+head.dataset.bar);
        return;
      }
      const {bar,beat} = scorePoint(e);
      if (S.selectLoop) { selectBar(bar); return; }
      const note = S.notes[e.target.dataset.i];
      const onset = note && Number(e.target.dataset.beat ?? note.s);
      if (S.wait && note) {
        if (S.loopB != null && (onset < loopStart() || onset >= loopEnd())) return;
        seekBeat(onset);
        window.SMF.note(note.p, Math.min(1.2, note.d * 60 / S.bpm));
        return;
      }
      const running = S.playing && !S.counting && !S.loading;
      seekBeat(note ? onset : beat);
      if(note && !running) window.SMF.note(note.p,Math.min(1.2,note.d*60/S.bpm));
    };
  }
  function resetWait(fromStart) { if (window._resetWait) window._resetWait(fromStart); }

  function wire() {
    wirePractice();
    const volumeInput = $('#volume');
    volumeInput.value = S.volume;
    $('#volumeText').textContent = S.volume + '%';
    volumeInput.oninput = () => {
      S.volume = +volumeInput.value;
      $('#volumeText').textContent = S.volume + '%';
      remember('volume',String(S.volume));
      if (MG) MG.gain.setTargetAtTime(S.volume/100,S.ctx.currentTime,.01);
    };
    // 记住校准偏移与缩放
    try {
      const saved = JSON.parse(localStorage.getItem('smf2.pref2') || '{}');
      if (typeof saved.syncMs === 'number') { S.syncMs = saved.syncMs; $('#sync').value = S.syncMs; $('#syncv').textContent = (S.syncMs > 0 ? '+' : '') + S.syncMs + ' ms'; }
      if (typeof saved.scale === 'number') { S.scale = saved.scale; $('#zoom').value = S.scale; }
    } catch (e) { }
    const save = () => {
      try { localStorage.setItem('smf2.pref2', JSON.stringify({ syncMs: S.syncMs, scale: S.scale })); } catch (e) { }
    };
    // 音画校准：只有手动拖动，不设自动测量
    const zero = $('#synczero');
    if (zero) zero.addEventListener('click', e => {
      e.stopPropagation();
      $('#sync').value = 0;
      $('#sync').dispatchEvent(new Event('input'));
    });

    // 节拍器开关（记住上次选择）
    const mbtn = $('#metro');
    const paintMetro = () => {
      if (!mbtn) return;
      mbtn.classList.toggle('on', !!S.metro);
      mbtn.setAttribute('aria-pressed', S.metro ? 'true' : 'false');
    };
    try { S.metro = localStorage.getItem('smf2.metro') === '1'; } catch (e) { }
    paintMetro();
    if (mbtn) mbtn.addEventListener('click', () => {
      S.metro = !S.metro;
      paintMetro();
      syncMobileDock();
      S.metroNext = null;
      try { localStorage.setItem('smf2.metro', S.metro ? '1' : '0'); } catch (e) { }
    });

    $('#play').addEventListener('click', async () => {
      if (S.wait && $('#waitExit')) $('#waitExit').click();
      if (S.playing) { pause(); return; }
      if (S.startBeat >= S.totalBeats) seekBeat(0);
      resetDone(S.startBeat);
      await play();
    });

    $('#progRail').addEventListener('keydown', e => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.stopPropagation(); e.preventDefault();
      seekBeat(e.key==='Home' ? 0 : e.key==='End' ? S.totalBeats :
        beatNow() + (e.key==='ArrowRight' ? 1 : -1));
    });

    const atQ = new URLSearchParams(location.search).get('at');
    if (atQ !== null) {
      seekBeat(parseFloat(atQ) || 0);
    }
    // 调试/截图用：?sync=1 直接展开音画校准面板
    if (new URLSearchParams(location.search).get('sync') === '1') {
      const p0 = $('#syncpad'), m0 = $('#syncmask');
      if (p0) p0.classList.add('open');
      if (m0) m0.classList.add('open');
    }
    function setBpm(v) {
      window.PitchMeter?.interruptRank();
      const nv = Math.max(30, Math.min(240, Math.round(+v || S.bpm)));
      if (S.counting || S.loading) pause();
      const ab = S.playing ? audioBeatNow() : S.startBeat;
      S.bpm = nv;
      if (S.playing) {
        stopAudio();
        S.startCtx = S.ctx.currentTime;
        S.startBeat = Math.max(0, Math.min(ab, S.totalBeats));
        resetDone(S.startBeat);
        S.metroNext = null;
        scheduleTick();
      }
      try {
        const mem = JSON.parse(localStorage.getItem('smf2.bpm') || '{}');
        if (S.piece && !S.exam) mem[String(S.piece.no)] = nv;
        localStorage.setItem('smf2.bpm', JSON.stringify(mem));
      } catch (e) { }
      $('#bpm').value = nv;
      if ($('#bpmn')) $('#bpmn').value = nv;
      $('#speed').textContent = speedText(nv);
      syncPresets();
      syncMobileDock();
      render();
    }
    window._setBpm = setBpm;
    $('#bpm').addEventListener('input', e => setBpm(+e.target.value));
    if ($('#bpmDown')) $('#bpmDown').addEventListener('click', () => setBpm(S.bpm - 5));
    if ($('#bpmUp')) $('#bpmUp').addEventListener('click', () => setBpm(S.bpm + 5));
    if ($('#bpmn')) {
      $('#bpmn').addEventListener('change', e => setBpm(+e.target.value));
      $('#bpmn').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
      $('#bpmn').addEventListener('dblclick', () => { if (S.piece) setBpm(S.piece.bpm); });
    }
    if ($('#speed')) {
      $('#speed').addEventListener('dblclick', () => { if (S.piece) setBpm(S.piece.bpm); });
    }
    document.querySelectorAll('#presets button[data-rate]').forEach(b => b.addEventListener('click', () => {
      if (!S.piece) return;
      setBpm(Math.round(S.piece.bpm * (+b.dataset.rate)));
    }));
    if ($('#mix')) {
      $('#mix').addEventListener('input', e => {
        S.mix = Math.max(0, Math.min(100, Math.round(+e.target.value)));
        remember('mix', String(S.mix));
        if ($('#mixv')) $('#mixv').textContent = '人声 ' + S.mix + '%';
      });
    }

    document.querySelectorAll('#seg button').forEach(b => b.addEventListener('click', async () => {
      const was = S.playing && !window.PitchMeter?.isActive(), beat = was && !S.loading && !S.counting ? beatNow() : S.startBeat;
      S.voice = b.dataset.m;
      remember('voice', S.voice);
      syncHud();
      notifyState();
      for (const voice of voicesFor(S.voice)) void prefetchKit(voice);
      if (was) {
        S.playSeq++;
        stopSched();
        stopAudio();
        cancelAnimationFrame(S.raf);
        S.playing = false;
        S.startBeat = Math.max(0, Math.min(beat, S.totalBeats));
        resetDone(S.startBeat);
        await play(false);
      } else if (audioWarmed) warmCurrent();
    }));

    $('#mode').addEventListener('change', e => {
      S.labelMode = e.target.value;
      S.doPc = S.labelMode === 'key' ? (S.keyDoPc || 0) : 0;
      try {
        const m = JSON.parse(localStorage.getItem('smf2.key') || '{}');
        m.__mode = S.labelMode;
        localStorage.setItem('smf2.key', JSON.stringify(m));
      } catch (err) { }
      build(); syncHud(); render(); notifyState();
      if (audioWarmed) warmCurrent();
    });
    $('#zoom').addEventListener('input', e => { S.scale = +e.target.value; applyScale(); render(); save(); syncHud(); });
    if ($('#zoomReset')) {
      $('#zoomReset').addEventListener('click', () => {
        S.scale = 1; $('#zoom').value = 1; applyScale(); render(); save(); syncHud();
      });
    }
    $('#sync').addEventListener('input', e => {
      S.syncMs = +e.target.value;
      $('#syncv').textContent = (S.syncMs > 0 ? '+' : '') + S.syncMs + ' ms';
      save(); render(); syncHud();
    });

    // 自动读取设备尺寸与可视视口，切换独立移动端 UI / 桌面端 UI 并动态分配控件槽位
    const moreBtn = $('#moreBtn'), moreMenu = $('#moreMenu'), moreMask = $('#moreMask'), moreClose = $('#moreClose');
    const mSheetMask = $('#mSheetMask'), mPieceSheet = $('#mPieceSheet'), mSpeedSheet = $('#mSpeedSheet');
    const mPieceBtn = $('#mPieceBtn'), mSpeedBtn = $('#mSpeedBtn'), mMoreBtn = $('#mMoreBtn');
    let activeMobileSheet = null;
    let lastMobileState = null;

    function openMobileSheet(kind) {
      activeMobileSheet = kind || null;
      const isMob = document.body.classList.contains('ui-mobile');
      if (mPieceSheet) mPieceSheet.classList.toggle('open', isMob && activeMobileSheet === 'piece');
      if (mSpeedSheet) mSpeedSheet.classList.toggle('open', isMob && activeMobileSheet === 'speed');
      if (moreMenu && isMob) moreMenu.hidden = activeMobileSheet !== 'more';
      if (mSheetMask) mSheetMask.classList.toggle('open', isMob && !!activeMobileSheet);
      if (mSpeedBtn) mSpeedBtn.classList.toggle('on', activeMobileSheet === 'speed');
      if (mMoreBtn) {
        mMoreBtn.classList.toggle('on', activeMobileSheet === 'more');
        mMoreBtn.setAttribute('aria-expanded', String(activeMobileSheet === 'more'));
      }
      if (moreBtn) {
        moreBtn.classList.toggle('on', activeMobileSheet === 'more');
        moreBtn.setAttribute('aria-expanded', String(activeMobileSheet === 'more'));
      }
    }
    window._closeMobileSheets = () => openMobileSheet(null);

    const openMore = v => {
      if (document.body.classList.contains('ui-mobile')) {
        openMobileSheet(v ? 'more' : null);
        return;
      }
      if (!moreMenu || !moreBtn) return;
      moreMenu.hidden = !v;
      moreBtn.classList.toggle('on', v);
      moreBtn.setAttribute('aria-expanded', String(v));
      if (moreMask) moreMask.classList.toggle('open', false);
    };

    function syncResponsiveSlots(isMobile) {
      if (isMobile === lastMobileState) return;
      lastMobileState = isMobile;
      openMobileSheet(null);
      if (moreMenu) moreMenu.hidden = true;
      const maskSel = $('#maskMode'), progbar = $('#progbar'), mastered = $('#mastered'),
            sub = $('#sub'), picks = $('#picks'), bpmStep = $('#bpmStep'), bpmRange = $('#bpm'),
            presets = $('#presets'), seg = $('#seg'), mixctl = $('#mixctl'),
            loop = $('#loop'), faster = $('#faster'), waitBtn = $('#waitBtn'),
            examBtn = $('#examBtn'), quizBtn = $('#quizBtn'),
            solCtl = $('#solCtl'), views = $('#views'), metro = $('#metro');
      if (isMobile) {
        if (maskSel && $('#mMaskSlot')) $('#mMaskSlot').appendChild(maskSel);
        if (progbar && $('#mProgSlot')) $('#mProgSlot').appendChild(progbar);
        if (mastered && $('#mMasteredSlot')) $('#mMasteredSlot').appendChild(mastered);
        if (sub && $('#mPieceSubSlot')) $('#mPieceSubSlot').appendChild(sub);
        if (picks && $('#mPicksSlot')) $('#mPicksSlot').appendChild(picks);
        if (bpmStep && $('#mBpmStepSlot')) $('#mBpmStepSlot').appendChild(bpmStep);
        if (bpmRange && $('#mBpmRangeSlot')) $('#mBpmRangeSlot').appendChild(bpmRange);
        if (presets && $('#mSpeedPresetSlot')) $('#mSpeedPresetSlot').appendChild(presets);
        if ($('#mModeSlot')) {
          [loop, waitBtn, examBtn, quizBtn, faster].forEach(el => { if (el) $('#mModeSlot').appendChild(el); });
        }
        if (seg && $('#mVoiceSlot')) $('#mVoiceSlot').appendChild(seg);
        if (mixctl && $('#mMixSlot')) $('#mMixSlot').appendChild(mixctl);
        if (solCtl && $('#mSolSlot')) $('#mSolSlot').appendChild(solCtl);
        if (views && $('#mViewSlot')) $('#mViewSlot').appendChild(views);
        if (metro && $('#mMetroSlot')) $('#mMetroSlot').appendChild(metro);
        if (moreMenu) document.body.appendChild(moreMenu);
      } else {
        const meta = $('#headerMeta'), tools = $('#headerTools'), picksBar = $('.picks-bar'),
              nextPiece = $('#nextPiece'), stageEl = $('#stage'), bpmCtl = $('#bpmCtl'),
              fMain = $('#footerMain'), speedEl = $('#speed'), fStrip = $('#footerStrip'),
              micBtn = $('#micBtn'), moreWrap = $('#moreWrap');
        if (mastered && meta) meta.appendChild(mastered);
        if (sub && meta) meta.appendChild(sub);
        if (tools) {
          [solCtl, maskSel, views, examBtn, quizBtn].forEach(el => { if (el) tools.appendChild(el); });
        }
        if (picks && picksBar) picksBar.insertBefore(picks, nextPiece || null);
        if (progbar && stageEl) document.body.insertBefore(progbar, stageEl);
        if (bpmStep && bpmCtl) bpmCtl.appendChild(bpmStep);
        if (bpmRange && bpmCtl) bpmCtl.appendChild(bpmRange);
        if (presets && fMain) fMain.insertBefore(presets, speedEl || null);
        if (fStrip) {
          [seg, mixctl, loop, faster, waitBtn, micBtn, metro].forEach(el => { if (el) fStrip.appendChild(el); });
        }
        if (moreMenu && moreWrap) moreWrap.appendChild(moreMenu);
        if (mSheetMask) mSheetMask.classList.remove('open');
      }
      if (window.SMF_KB?.syncMobile) window.SMF_KB.syncMobile(isMobile);
    }

    const layoutChoice=$('#layoutChoice');
    layoutChoice.value=document.body.dataset.layout;
    $('#restoreAuto').onclick=()=>{
      openMore(false);
      layoutChoice.value='auto';
      window.SMFLayout.choose('auto');
    };
    layoutChoice.addEventListener('change',()=>{
      openMore(false);
      window.SMFLayout.choose(layoutChoice.value);
    });

    // 移动端顶栏与底部 5 槽底座交互绑定
    if (mPieceBtn) mPieceBtn.addEventListener('click', () => openMobileSheet(activeMobileSheet === 'piece' ? null : 'piece'));
    if ($('#mPieceClose')) $('#mPieceClose').addEventListener('click', () => openMobileSheet(null));
    if (mSpeedBtn) mSpeedBtn.addEventListener('click', () => openMobileSheet(activeMobileSheet === 'speed' ? null : 'speed'));
    if ($('#mSpeedClose')) $('#mSpeedClose').addEventListener('click', () => openMobileSheet(null));
    if (mMoreBtn) mMoreBtn.addEventListener('click', () => openMobileSheet(activeMobileSheet === 'more' ? null : 'more'));
    if (mSheetMask) mSheetMask.addEventListener('click', () => openMobileSheet(null));
    if ($('#mPlay')) $('#mPlay').addEventListener('click', () => $('#play')?.click());
    if ($('#mRestart')) $('#mRestart').addEventListener('click', () => $('#restart')?.click());
    if ($('#mMicBtn')) $('#mMicBtn').addEventListener('click', () => $('#micBtn')?.click());
    if ($('#mPianoBtn')) $('#mPianoBtn').addEventListener('click', () => window.SMF_KB?.toggle?.());
    if ($('#mVoiceBtn')) {
      $('#mVoiceBtn').addEventListener('click', () => {
        const order = ['piano', 'jennifer', 'both'];
        const next = order[(order.indexOf(S.voice) + 1) % order.length];
        document.querySelector('#seg button[data-m="' + next + '"]')?.click();
      });
    }

    if (moreBtn && moreMenu) {
      moreBtn.addEventListener('click', e => { e.stopPropagation(); openMore(moreMenu.hidden); });
      if (moreMask) moreMask.addEventListener('click', () => openMore(false));
      if (moreClose) moreClose.addEventListener('click', () => openMore(false));
      ['#loop', '#waitBtn', '#examBtn', '#quizBtn'].forEach(sel => {
        const el = $(sel);
        if (el) el.addEventListener('click', () => {
          if (document.body.classList.contains('ui-mobile')) openMobileSheet(null);
        });
      });
      document.addEventListener('click', e => {
        if (!document.body.classList.contains('ui-mobile') && !moreMenu.hidden && !e.target.closest?.('.more-wrap')) {
          openMore(false);
        }
      });
    }

    // 音画校准面板
    const pad = $('#syncpad'), mask = $('#syncmask'), sbtn = $('#syncbtn');
    const openPad = v => {
      if (!pad) return;
      if (v) openMore(false);
      pad.classList.toggle('open', v);
      if (mask) mask.classList.toggle('open', v);
      if (sbtn) sbtn.classList.toggle('on', v);
    };
    if (sbtn) sbtn.addEventListener('click', () => openPad(!pad.classList.contains('open')));
    ['#syncclose', '#syncdone'].forEach(sel => {
      const b = $(sel); if (b) b.addEventListener('click', () => openPad(false));
    });
    if (mask) mask.addEventListener('click', () => openPad(false));

    const stage = $('#stage');
    let dragging = false, wasPlaying = false, downX = 0, downBeat = 0, moved = false;
    const beatAtX = clientX => {
      const r = stage.getBoundingClientRect();
      const u = (clientX - r.left + S.off) / S.sc;
      return (u - XL) / V;
    };
    stage.addEventListener('pointerdown', e => {
      if (isSheet() && (S.counting || S.loading)) pause();
      if (isSheet()) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      dragging = true; moved = false; wasPlaying = S.playing && !S.counting && !S.loading;
      downX = e.clientX;
      downBeat = S.playing ? beatNow() : S.startBeat;
      if (S.playing) pause();
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('drag');
    });
    stage.addEventListener('pointermove', e => {
      if (!dragging) return;
      e.preventDefault();
      const dx = e.clientX - downX;
      if (Math.abs(dx) > 3) moved = true;
      if (moved) seekBeat(downBeat - dx / S.sc / V);
    });
    stage.addEventListener('pointerup', e => {
      if (!dragging) return;
      dragging = false; stage.classList.remove('drag');
      if (!moved) {
        const hitEl = document.elementFromPoint(e.clientX, e.clientY);
        const head = hitEl?.closest?.('.bar-head');
        if (head && !S.selectLoop) toggleFlag(+head.dataset.bar);
        else if (S.selectLoop) selectBar(scorePoint(e).bar);
        else seekBeat(beatAtX(e.clientX));
      }
      if (wasPlaying) { resetDone(S.startBeat); play(false); }
    });
    stage.addEventListener('pointercancel', () => { dragging = false; stage.classList.remove('drag'); });
    stage.addEventListener('wheel', e => {
      if (isSheet()) return;
      e.preventDefault();
      const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / (V * S.sc);
      seekBeat((S.playing ? beatNow() : S.startBeat) + delta * 1.4);
    }, { passive: false });
    stage.addEventListener('dragstart', e => e.preventDefault());
    stage.addEventListener('selectstart', e => e.preventDefault());
    stage.addEventListener('contextmenu', e => e.preventDefault());

    if (window.ResizeObserver) new ResizeObserver(keepNoteVisible).observe($('#wrap'));
    window.SMFLayout.subscribe(vp=>{
      const modeChanged = lastMobileState!==null && vp.isMobile !== lastMobileState;
      syncResponsiveSlots(vp.isMobile);
      const curW = Math.max(280, ($('#wrap')?.clientWidth || vp.vw) - 12);
      syncHud();
      if (modeChanged || Math.abs(curW - (S.lastBuildW || 0)) >= 2) build();
      else applyScale();
      render();
    });
    window.addEventListener('keydown', e => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"].open[aria-modal=true]')) return;
      if (e.code === 'Escape') {
        if (activeMobileSheet) { openMobileSheet(null); return; }
        if (moreMenu && !moreMenu.hidden) { openMore(false); return; }
        if (pad && pad.classList.contains('open')) { openPad(false); return; }
        if (S.selectLoop) { S.selectLoop = false; S.loopA = S.loopB = null; updateLoop(); return; }
      }
      if (e.target.closest?.('#kb .key') && ['ArrowLeft','ArrowRight','Home','End'].includes(e.code)) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.altKey && e.code === 'ArrowLeft') { e.preventDefault(); window._stepPiece?.(-1); return; }
      if (e.altKey && e.code === 'ArrowRight') { e.preventDefault(); window._stepPiece?.(1); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code==='Space' && e.target.closest?.('button,[role=button]')) return;
      if (e.code === 'Space') { e.preventDefault(); $('#play').click(); }
      else if (e.code === 'KeyR' && !$('#quizDialog')?.classList.contains('open')) { e.preventDefault(); $('#restart')?.click(); }
      else if (e.code === 'ArrowRight' || e.code === 'BracketRight') { e.preventDefault(); seekBeat((S.playing ? beatNow() : S.startBeat) + 1); }
      else if (e.code === 'ArrowLeft' || e.code === 'BracketLeft') { e.preventDefault(); seekBeat((S.playing ? beatNow() : S.startBeat) - 1); }
    });
  }

  function debugDump() {
    const rows = S.notes.slice(0, 10).map((n, i) =>
      'i=' + i + ' midi=' + n.p + ' d=' + diatonic(n.p) + ' y=' + yOf(n.p) + ' x=' + S.geo[i].x +
      ' el=' + (S.geo[i] ? S.geo[i].y : '?'));
    const svg = $('#score');
    rows.push('stageCW=' + $('#stage').clientWidth + ' stageH=' + $('#stage').clientHeight + ' svgH=' + svg.getAttribute('height') + ' H=' + S.height + ' sc=' + S.sc.toFixed(3) + ' lat=' + ((S.ctx && S.ctx.outputLatency) || 'n/a'));
    rows.push('viewBox=' + svg.getAttribute('viewBox') + ' attrW=' + svg.getAttribute('width') +
      ' bbox=' + JSON.stringify(svg.getBBox()) + ' sc=' + S.sc);
    document.body.insertAdjacentHTML('beforeend',
      '<pre style="position:fixed;left:0;bottom:0;z-index:9;background:#fff;font:11px monospace;padding:6px;max-width:100%">' +
      rows.join('<br>') + '</pre>');
  }

  function autoTest() {
    setTimeout(async () => { resetDone(0); await play(); }, 300);
    setTimeout(() => {
      const st = '已排 ' + STATS.fired + ' 音 / 迟到 ' + STATS.late +
        ' / 最差 ' + STATS.worst.toFixed(1) + ' ms / outputLatency=' +
        ((S.ctx && S.ctx.outputLatency) || 0) + ' / baseLatency=' + ((S.ctx && S.ctx.baseLatency) || 0) +
        ' / state=' + (S.playing ? 'playing' : 'stopped') + ' / beat=' + beatNow().toFixed(2);
      document.body.insertAdjacentHTML('beforeend',
        '<pre id="st" style="position:fixed;left:0;top:0;z-index:99;background:#fff;font:12px monospace;padding:4px">' + st + '</pre>');
    }, 3500);
  }

  /* ---------------- 给下方小钢琴用的对外接口（keyboard.js 调用） ---------------- */
  window.SMF = {
    relayout() { if (S.rows && S.rows.length) { applyScale(); render(); } },
    ensure() {
      const ctx = ensureCtx();
      void resumeAudio(ctx);
      return ctx;
    },
    voice: () => S.voice,
    bpm: () => S.bpm,
    doPc: () => S.doPc || 0,
    activeMidi: () => S.activeMidi,
    isPlaying: () => !!(S.playing && !S.loading && !S.counting),
    isWaitMode: () => !!S.wait,
    solfaOf: midi => solfaOf(midi),
    currentTargetNote: () => {
      if (S.wait && S.waitDone) return null;
      const idx = S.wait ? S.waitIdx : S.curIndex;
      if (!S.notes[idx]) return null;
      const n = noteSegment(S.notes[idx], loopStart(), loopEnd());
      return {
        index: n.index, p: n.p, s: n.s, d: n.d,
        bar: Math.floor(n.s / S.bpb),
        name: solfaOf(n.p).name,
      };
    },
    pause: () => { if (S.playing) pause(); stopPreviews(); },
    isExam: () => S.exam,
    refreshGuide() {
      if (!S.playing) return;
      const count = S.counting || S.loading;
      pause();
      return play(count);
    },
    refreshTakeHints(){
      if(!S.piece || !S.notes.length)return;
      S.curIndex=-2;
      paintAt(beatNow());
    },
    prepareRank(rate=1) {
      if (S.playing) pause();
      if (S.wait) $('#waitExit').click();
      S.loopA = S.loopB = null;
      S.selectLoop = S.faster = false;
      S.bpm = Math.round(S.piece.bpm*rate);
      S.countIn = true;
      $('#countIn').setAttribute('aria-pressed','true');
      updateLoop();
      syncHud();
      seekBeat(0);
    },
    playRank: () => play(true),
    restartTake: () => {
      if (S.wait) return resetWait(true);
      seekBeat((S.loopA ?? 0)*S.bpb);
      return play(true);
    },
    prepareQuiz: () => {
      if (S.playing) pause();
      if (S.wait) $('#waitExit').click();
      if (S.exam) $('#examExit').click();
      window.PitchMeter?.stop();
      stopPreviews();
    },
    stopPreviews,
    practiceMode: () => S.wait ? '逐音练习' : S.exam ? '抽考 · 无旋律' : window.PitchMeter?.freeKey() ? '独立视唱' : '辅助练习',
    practiceNotes: () => window.SMF.currentNotes().filter(n =>
      n.s + n.d > loopStart() && n.s < loopEnd() &&
      (!S.wait || n.index >= (S.waitRange?.first ?? 0)))
      .map(n => noteSegment(n, loopStart(), loopEnd())),
    // Input frames and the guide use the same audio clock, in score beats.
    captureBeat: () => S.playing && !S.wait && !S.loading && !S.counting
      ? beatNow()-.06*S.bpm/60 : null,
    scoringTarget: () => {
      if (S.wait) return S.waitDone ? null : window.SMF.currentTargetNote();
      if (!S.playing || S.loading || S.counting) return null;
      const beat = beatNow() - .06*S.bpm/60;
      const n = S.notes.find(n => beat>=n.s && beat<n.s+n.d && beat>=loopStart() && beat<loopEnd());
      if (!n) return null;
      const {s, bar} = noteSegment(n, loopStart(), loopEnd());
      return {index:n.index,p:n.p,s,bar,name:sylOf(n.p)};
    },
    inputNote: (midi, opts) => window._handleWaitInput ? window._handleWaitInput(midi, opts) : false,
    flagBars: bars => {
      if (!S.piece || !Array.isArray(bars) || !bars.length) return;
      const key = String(S.piece.no);
      const set = new Set(getFlags(key));
      for (const b of bars) if (Number.isInteger(b) && b >= 0) set.add(b);
      S.flags[key] = [...set].sort((a, b) => a - b);
      remember('flags', JSON.stringify(S.flags));
      paintFlags();
      buildProgress();
    },
    allPieces: () => (S.pieces || []).slice(),
    notesOf: no => notesOf(no),
    currentNotes: () => S.notes.map(n => ({ index: n.index, p: n.p, s: n.s, d: n.d, bar: Math.floor(n.s / S.bpb) })),
    pieceInfo: () => {
      if (!S.piece) return null;
      let minMidi = 127, maxMidi = 0;
      for (const n of S.notes) { if (n.p < minMidi) minMidi = n.p; if (n.p > maxMidi) maxMidi = n.p; }
      return {
        no: S.piece.no, title: S.piece.title,
        bars: Math.max(1, Math.ceil(S.totalBeats / S.bpb)), bpb: S.bpb,
        bpm: S.piece.bpm, curBpm: S.bpm, noteCount: S.notes.length,
        minMidi, maxMidi, mask: S.mask, doPc: S.doPc || 0, keyDoPc: S.keyDoPc || 0,
      };
    },
    seekBeat: b => seekBeat(b),
    setSpeedRate: rate => { if (S.piece && window._setBpm) window._setBpm(S.piece.bpm * rate); },
    enterWait: () => { if (window._enterWait) window._enterWait(); },
    setMask: mode => { if (window._setMask) window._setMask(mode); },
    markMastered: () => { if (window._markMastered) window._markMastered(); },
    playTonic: () => {
      const midi = 60 + (S.keyDoPc || 0);
      return window.SMF.playMidi(midi, 0.9, 'piano');
    },
    loopBar: barIdx => {
      if (!S.piece || !Number.isInteger(barIdx) || barIdx < 0) return;
      if (S.playing) pause();
      S.loopA = barIdx;
      S.loopB = barIdx;
      S.selectLoop = false;
      updateLoop();
      seekBeat(barIdx * S.bpb);
    },
    onPlaybackEnd(fn) {
      if (typeof fn !== 'function') return () => { };
      END_SUBS.add(fn);
      return () => END_SUBS.delete(fn);
    },
    pieceRange: () => {
      if (!S.piece || !S.notes.length) return null;
      let min = 127, max = 0;
      for (const n of S.notes) { if (n.p < min) min = n.p; if (n.p > max) max = n.p; }
      return { no: S.piece.no, min, max };
    },
    subscribe(fn) {
      if (typeof fn !== 'function') return () => { };
      SUBS.add(fn);
      return () => SUBS.delete(fn);
    },
    kits: () => ({
      piano: (KITS.piano && KITS.piano.list.length) || 0,
      jennifer: (KITS.jennifer && KITS.jennifer.list.length) || 0,
    }),
    async earPrompt(midi) {
      stopPreviews();
      const seq = S.previewSeq;
      const ctx = ensureCtx();
      await Promise.all([resumeAudio(ctx), loadKit('piano',[60,midi])]);
      if (seq !== S.previewSeq || ctx.state !== 'running' || !hasPitches('piano',[60,midi])) return null;
      const start = ctx.currentTime + .03;
      emit(60,start,.30,'piano',0,0,S.previews);
      emit(midi,start+.46,.85,'piano',0,0,S.previews);
      return { ctx, at:start+.46 };
    },
    async playMidi(midi, dur = 0.9, voiceOverride = 'piano') {
      if (window.PitchMeter?.assessing()) return false;
      const seq = S.previewSeq;
      const ctx = ensureCtx();
      const resumed = resumeAudio(ctx);
      const voice = voiceOverride || 'piano';
      await Promise.all(voicesFor(voice).map(v => loadKit(v, [midi])));
      if (voice === 'jennifer' && needsFallback(midi)) await loadKit('piano', [midi]);
      await resumed;
      if (seq !== S.previewSeq) return false;
      const now = ctx.currentTime;
      S.previews = S.previews.filter(event => event.end > now);
      return emit(midi, now + .01, Math.max(.08, dur), voice, .01, 0, S.previews);
    },
    hold(midi) {
      if (window.PitchMeter?.assessing()) return {stop(){}};
      const seq = S.previewSeq;
      const ctx = ensureCtx();
      const resumed = resumeAudio(ctx), voice = S.voice;
      let released = false;
      const active = [];
      const stopAll = () => {
        released = true;
        for (const ev of active) {
          if (typeof ev.release === 'function') ev.release();
        }
        active.length = 0;
      };
      (async () => {
        await Promise.all(voicesFor(voice).map(v => loadKit(v, [midi])));
        if (voice === 'jennifer' && needsFallback(midi)) await loadKit('piano', [midi]);
        await resumed;
        if (seq !== S.previewSeq) return;
        const now = ctx.currentTime;
        S.previews = S.previews.filter(event => event.end > now);
        if (released) {
          // 极速轻触在解码完成前就抬手：仍补一个短促清晰触键音，避免吞音
          emit(midi, now + .008, .24, voice, .008, 0, S.previews);
          return;
        }
        buses ||= PracticeAudio.room(ctx, master());
        const levels = mixLevels(voice);
        let played = false;
        const startLayer = (kit, vocal, level) => {
          if (!kit?.list.length || !(level > 0)) return;
          const pitch = vocal ? pickVocalSample(kit.list, midi) : nearest(kit.list, midi);
          if (pitch == null) return;
          const rate = 2 ** ((midi - pitch) / 12);
          const ev = PracticeAudio.hold(ctx, vocal ? buses.vocal : buses.piano,
            kit.bufs.get(pitch), rate, level, vocal);
          S.previews.push(ev);
          active.push(ev);
          played = true;
        };
        if (voice !== 'piano') startLayer(KITS.jennifer, true, levels.vocal);
        if (voice !== 'jennifer' || !played) startLayer(KITS.piano, false, played ? levels.piano : .9);
      })().catch(() => {});
      return { stop: stopAll };
    },
    async note(midi, dur) {
      if (window.PitchMeter?.assessing()) return false;
      const seq = S.previewSeq;
      const ctx = ensureCtx();
      const resumed = resumeAudio(ctx), voice = S.voice;
      await Promise.all(voicesFor(voice).map(v => loadKit(v, [midi])));
      if (voice === 'jennifer' && needsFallback(midi)) await loadKit('piano', [midi]);
      await resumed;
      if (seq !== S.previewSeq) return false;
      const now = ctx.currentTime;
      S.previews = S.previews.filter(event => event.end > now);
      return emit(midi, now + .012, Math.max(.08, dur || 1.1), voice, .012, 0, S.previews);
    }
  };

  /* 采样覆盖自检：?kittest=1 时先载第 8 首（只用 C E G），再换第 18 首（含 F/A/B），
     检查后者的音高是否仍落在自己的采样上（修复前会被邻近音顶替）。 */
  async function kitTest() {
    const snap = () => {
      const k = KITS.jennifer || { bufs: new Map(), list: [] };
      const want = [57, 65, 71];
      return { list: k.list.slice(), want: want.map(p => ({ p: p, has: k.bufs.has(p), got: k.bufs.has(p) ? p : nearest(k.list, p) })) };
    };
    load('08'); S.voice = 'jennifer'; await loadKit('jennifer');
    const a = snap();
    load('18'); S.voice = 'jennifer'; await loadKit('jennifer');
    const b = snap();
    document.body.setAttribute('data-kittest', JSON.stringify({ first: a, after: b }));
  }

  document.addEventListener?.('visibilitychange', () => {
    if (document.hidden && S.playing) pause();
  });
  boot().then(() => {
    document.body.classList.remove('booting');
    fillKeys(); wire(); prepareAudio();
    if (/debug=1/.test(location.search)) debugDump();
    if (/auto=1/.test(location.search)) autoTest();
    if (/kittest=1/.test(location.search)) kitTest();
  })
    .catch(err => {
      document.body.classList.remove('booting');
      const error = document.createElement('div');
      error.setAttribute('role','alert');
      error.textContent = '载入失败，请检查曲谱或网络。' + err.message;
      const retry = document.createElement('button');
      retry.textContent = '重试';
      retry.onclick = () => location.reload();
      error.append(retry);
      document.body.prepend(error);
    });
})();
