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
    voice: 'piano', labelMode: 'fixed', playing: false, startCtx: 0, startBeat: 0, syncMs: 0,
    metro: false, metroNext: null,
    totalBeats: 0, bpb: 2, raf: 0, schedTimer: 0, playSeq: 0, scheduled: [],
    previewSeq: 0, previews: [],
    curIndex: -1, activeMidi: null, geo: [], sc: 1, off: 0,
  };
  const SUBS = new Set();
  function notifyState() {
    SUBS.forEach(fn => { try { fn(); } catch (e) { } });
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
  async function boot() {
    const [p, n, k] = await Promise.all([
      fetch('data/pieces.json').then(r => r.json()),
      fetch('data/notes.json').then(r => r.json()),
      fetch('data/keys.json').then(r => r.json()).catch(() => []),
    ]);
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

  function load(no) {
    // 换曲只换谱面，不自动发声：先停掉正在播放的时间线，停在开头等用户按播放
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
    // 每首曲自己的速度：换曲回来沿用上次调好的 BPM
    try {
      const mem = JSON.parse(localStorage.getItem('smf2.bpm') || '{}');
      const kb = mem[String(S.piece.no)];
      if (typeof kb === 'number') S.bpm = Math.max(30, Math.min(240, Math.round(kb)));
    } catch (e) { }
    S.totalBeats = S.piece.beats;
    S.loopA = S.loopB = null; S.selectLoop = false;
    S.bpb = S.piece.bpb || 2;
    $('#wrap').scrollTo(0,0);
    build(); syncHud(); seekBeat(0); applyScale(); render(); notifyState();
    if (audioWarmed) warmCurrent();
  }

  /* ---------------- 排版 ---------------- */
  function pref(key, fallback) {
    try { return localStorage.getItem('smf2.' + key) ?? fallback; } catch { return fallback; }
  }
  function remember(key, value) {
    try { localStorage.setItem('smf2.' + key, value); } catch {}
  }
  S.view = pref('view', 'sheet');
  S.mask = pref('mask', 'all');
  S.countIn = pref('count', '1') === '1';
  const isSheet = () => S.view === 'sheet';
  const loopEnd = () => S.loopB == null ? S.totalBeats : Math.min(S.totalBeats, (S.loopB+1)*S.bpb);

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
  function restsInBar(bar, previous) {
    const rests = [];
    let at = previous ? Math.max(bar.start, previous.s + previous.d) : bar.start;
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
      const base = Math.max(34, 26 + 30 * (next - b) ** .62);
      const dot = note && isDotted(note.d) ? 10 : 0;
      const flag = note && note.d <= .76 && !beamed.has(note) ? 12 : 0;
      const accidental = nextNote && hasAccidental(nextNote.p) ? 12 : 0;
      return { b, width: base + dot + flag + accidental };
    });
  }

  function build() {
    S.curIndex = -2;
    S.followRow = null; S.revealInit = false; S.revealBeat = null;
    const svg = $('#score');
    svg.replaceChildren();
    svg.dataset.mask = S.mask;
    const sheet = isSheet();
    $('#stage').classList.toggle('sheet', sheet);
    S.geo = []; S.beamOf = {}; S.rows = [];
    const count = Math.ceil(S.totalBeats/S.bpb);
    const perRow = sheet ? (window.innerWidth < 640 ? 2 : 4) : Math.max(1, count);
    let previous;
    const measures = Array.from({length: count}, (_, i) => {
      const start = i*S.bpb, end = Math.min(start+S.bpb, S.totalBeats);
      const notes = S.notes.filter(n => n.s >= start && n.s < end);
      const bar = { i, start, end, notes, groups: beamGroups(notes) };
      bar.rests = restsInBar(bar, previous);
      if (sheet) {
        bar.slots = opticalSlots(bar);
        bar.slotWidth = bar.slots.reduce((sum, slot) => sum + slot.width, 0);
      }
      if (notes.length) previous = notes[notes.length-1];
      return bar;
    });
    for (let i=0; i<count; i+=perRow) {
      const bars = measures.slice(i,i+perRow);
      const startX = sheet ? (i ? 70 : 104) : XL;
      const slotWidth = sheet ? bars.reduce((sum, bar) => sum + bar.slotWidth, 0) : 0;
      const fixedWidth = startX + bars.length * (BAR_PAD_L + BAR_PAD_R);
      S.rows.push({ bars, startX, slotWidth, fixedWidth });
    }
    const target = sheet ? Math.max(perRow === 2 ? 400 : 820, $('#wrap').clientWidth - 20,
      ...S.rows.map(row => row.fixedWidth + row.slotWidth)) : 0;
    const fullRows = sheet ? S.rows.filter(row => row.bars.length === perRow) : [];
    const stretch = row => (target - row.fixedWidth) / row.slotWidth;
    const average = fullRows.length ? fullRows.reduce((sum, row) => sum + stretch(row), 0) / fullRows.length : 1;
    S.width = sheet ? 0 : XL + V * S.totalBeats + 140;
    S.height = 0;
    S.rows.forEach((row, index) => {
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
      row.top = S.height;
      row.endX = x;
      if (sheet) S.width = Math.max(S.width, x + 20);
      drawRow(svg,row,index);
      S.height += row.height;
    });
    svg.setAttribute('viewBox', '0 0 '+S.width+' '+S.height);
    applyScale();
    updateLoop();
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

  function drawRow(svg,row,rowIndex) {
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

    const sheet = isSheet();
    for (const bar of row.bars) {
      bar.area = add('rect',{x:sheet ? bar.x : bar.x-12,y:-PAD,width:bar.width,height:1,class:'loop-area'});
      add('text',{x:bar.x-10,y:STAFF_TOP-28,class:'bar-number'},bar.i+1);
      if (!sheet) {
        for (let t = bar.start + 1; t < bar.end; t++) {
          const x = position(bar, t);
          add('line',{x1:x,x2:x,y1:STAFF_TOP,y2:Y_BOTTOM,class:'weak'});
        }
      }
      const edge = bar.x + bar.width;
      const final = bar.end === S.totalBeats;
      const x = sheet || final ? edge : edge - 12;
      if (final) {
        add('line',{x1:x-5.5,x2:x-5.5,y1:STAFF_TOP,y2:Y_BOTTOM,class:'bar-thin'});
        add('line',{x1:x,x2:x,y1:STAFF_TOP,y2:Y_BOTTOM,class:'bar-thick'});
      } else {
        add('line',{x1:x,x2:x,y1:STAFF_TOP,y2:Y_BOTTOM,class:'bar'});
      }
      bar.notes.forEach(n => { S.geo[n.index]={i:n.index,x:position(bar,n.s),y:yOf(n.p),s:n.s,d:n.d,up:null}; });
    }
    for(let i=0;i<5;i++)
      add('line',{x1:20,x2:row.endX,y1:Y_BOTTOM-i*SP,y2:Y_BOTTOM-i*SP,class:'staff'});
    add('text',{x:26,y:Y_BOTTOM-SP,class:'clef'},'\uE050');
    if(!rowIndex) [S.bpb,4].forEach((digit,i) =>
      add('text',{x:sheet ? 68 : 72,y:STAFF_TOP+(1+i*2)*SP,class:'meter'},String.fromCharCode(0xe080+digit)));

    // 符头 / 加线 / 变音记号 / 附点
    eachNote((n, i) => {
      const gx = S.geo[i].x, gy = S.geo[i].y;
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

    const stemX = (g, up) => g.x + (up ? 6.6 : -6.6);

    // 符杠
    const BEAM_GAP = 5.4;   // 两层符杠之间的距离
    row.bars.flatMap(bar => bar.groups).forEach(grp => {
      const gi = grp[0].index;
      const ys = grp.map(n => S.geo[n.index].y);
      const high = Math.min(...ys), low = Math.max(...ys);
      const up = low - MID_Y > MID_Y - high;
      const minStem = (grp.some(n => n.d <= .26) ? 3.8 : 3.5) * SP;
      const ty = up ? high - minStem : low + minStem;
      const ty2 = up ? ty + BEAM_GAP : ty - BEAM_GAP;
      grp.forEach(n => {
        const gg = S.geo[n.index];
        gg.up = up;
        add('line', { x1: stemX(gg, up), y1: gg.y + (up ? -3 : 3), x2: stemX(gg, up), y2: ty,
          class: 'stem', 'data-i': n.index });
        S.beamOf[n.index] = gi;
      });
      for (let k = 0; k + 1 < grp.length; k++) {
        const a = S.geo[grp[k].index], b = S.geo[grp[k + 1].index];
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
          const sx = stemX(S.geo[grp[k].index], up);
          const dir = k === 0 ? 1 : -1;
          add('path', { d: 'M' + sx + ' ' + ty2 + ' L' + (sx + dir * 12) + ' ' + ty2, class: 'beam', 'data-beam': gi, 'data-i': grp[k].index });
        }
      }
    });

    // 单音符的符干与符尾（全音符 d>=3.9 不画符干）
    eachNote((n, i) => {
      const gg = S.geo[i];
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

    for (const bar of row.bars) {
      for (const { b, glyph } of bar.rests) {
        add('text',{x:position(bar,b),y:glyph === '\uE4E3' ? MID_Y - SP : MID_Y,class:'rest'},glyph);
      }
    }
    let bottom = Math.max(Y_BOTTOM,...notes.map(n => S.geo[n.index].y+7));
    for(const el of g.querySelectorAll('.ledger,.stem,.beam,.flag')) {
      const box = el.getBBox();
      bottom = Math.max(bottom,box.y+box.height+(el.matches('.beam') ? 2.5 : 1));
    }
    const lyrY = Math.max(Y_BOTTOM+48,bottom+28);
    // 唱名
    eachNote((n, i) => {
      const sf = solfaOf(n.p);
      const cx = S.geo[i].x;
      add('text', { x: cx, y: lyrY, class: 'lyr', 'data-i': i }, sf.name);
      const cnt = Math.min(2, Math.abs(sf.oct));
      for (let k = 0; k < cnt; k++) {
        add('circle', {
          cx: cx + (k - (cnt - 1) / 2) * 4.6,
          cy: sf.oct > 0 ? lyrY - 14 : lyrY + 4,
          r: 1.5, class: 'od', 'data-i': i,
        });
      }
    });

    row.height = PAD+lyrY+20;
    row.bars.forEach(bar => bar.area.setAttribute('height',row.height));
    row.labels = [...g.querySelectorAll('.lyr,.od')];
    if(sheet) row.cursor = add('line',{x1:0,x2:0,y1:STAFF_TOP-10,y2:lyrY+8,class:'cursor',visibility:'hidden'});
  }

  function applyScale() {
    if (isSheet()) {
      S.sc = Math.min(1.35, $('#wrap').clientWidth/S.width) * S.scale;
      $('#score').setAttribute('width', S.width*S.sc);
      $('#score').setAttribute('height', S.height*S.sc);
      $('#stage').style.height = '';
      return;
    }
    const base = $('#stage').clientWidth < 520 ? 0.72 : 1;
    S.sc = base * S.scale;
    const svg = $('#score');
    svg.setAttribute('width', S.width * S.sc);
    svg.setAttribute('height', S.height * S.sc);
    $('#stage').style.height = Math.round(S.height * S.sc + 12) + 'px';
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
    $('#tlabel').textContent = fmtTime(Math.max(0, beat));
  }

  /** 把某一拍对应的音符整身点亮：符头、符干、符杠、符尾、加线、附点、变音记号、唱名，并同步小钢琴亮键 */
  function paintAt(beat) {
    const idx = S.notes.findIndex(n => beat >= n.s - 1e-3 && beat < n.s + Math.max(n.d, 1e-3));
    if (idx === S.curIndex) return;
    S.curIndex = idx;
    const nextMidi = idx >= 0 ? S.notes[idx].p : null;
    if (nextMidi !== S.activeMidi) {
      S.activeMidi = nextMidi;
      notifyState();
    }
    const svg = $('#score');
    svg.querySelectorAll('.on').forEach(e => e.classList.remove('on'));
    if (idx < 0) return;
    svg.querySelectorAll('[data-i="' + idx + '"]').forEach(el => el.classList.add('on'));
  }

  function fmtTime(beat) {
    const sec = beat * 60 / S.bpm, m = Math.floor(sec / 60), s = sec - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  /* ---------------- 音频 ---------------- */
  const KITS = {};
  const SAMPLE_VERSION = '20261211v7';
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
    const priority = [...new Set([...priorityPitches].map(midi => samplePitch(voice, packed.pitches, midi)))];
    await decodePitches(kit, ctx, priority);
    if (!kit.complete) kit.background ||= finishKit(kit, ctx).finally(() => { kit.background = null; });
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
    if (window.requestIdleCallback) window.requestIdleCallback(prefetchVocal);
    else setTimeout(prefetchVocal, 0);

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

  /* 按唱名音级挑样本：在匹配音级的样本中取最靠近目标 MIDI 音高的那个，减少移调幅度 */
  function pickByDegree(list, pc, targetMidi) {
    const ref = typeof targetMidi === 'number' ? targetMidi : 60;
    let best = list[0], bd = 99, bc = 999;
    for (const q of list) {
      const qp = ((q % 12) + 12) % 12;
      const diff = Math.abs(qp - pc);
      const d = Math.min(diff, 12 - diff);
      const c = Math.abs(q - ref);
      if (d < bd || (d === bd && c < bc)) { bd = d; best = q; bc = c; }
    }
    return best;
  }

  /* 固定唱名 / C 调直接按绝对音高取样（0 半音移调）；首调非 C 调按相对音级取对应唱名样本 */
  function pickVocalSample(list, midi) {
    if (!S.doPc) return nearest(list, midi);
    const degPc = (((midi - S.doPc) % 12) + 12) % 12;
    return pickByDegree(list, degPc, midi);
  }

  let MG = null;
  function master() {
    if (!MG) { MG = S.ctx.createGain(); MG.gain.value = 0.9; MG.connect(S.ctx.destination); }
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
    if (joined && S.voice !== 'piano' && KITS.jennifer?.list.length) {
      const kit = KITS.jennifer, pitch = pickVocalSample(kit.list, next.p);
      nextPre = PracticeAudio.preRoll(kit.bufs.get(pitch), 2 ** ((next.p-pitch)/12), durSec*.25);
    }
    const tail = breathEnd ? -.045 : joined ? (repeated ? -nextPre-.024 : .048) : 0;
    emit(n.p, t0, durSec, S.voice, advance, tail, S.scheduled, { incoming, nextPre, breathEnd });
  }

  let buses;
  function emit(midi, at, duration, voice, advance, tail, events, blend) {
    buses ||= PracticeAudio.room(S.ctx, master());
    let played = false;
    function layer(kit, vocal, level) {
      if (!kit?.list.length) return;
      const pitch = vocal ? pickVocalSample(kit.list, midi) : nearest(kit.list, midi);
      const rate = 2 ** ((midi - pitch) / 12);
      const event = PracticeAudio.sound(S.ctx, vocal ? buses.vocal : buses.piano,
        kit.bufs.get(pitch), rate, level, at, duration, vocal, advance, vocal || blend?.breathEnd ? tail : .12, blend);
      events.push(event);
      played = true;
    }
    if (voice !== 'piano') layer(KITS.jennifer, true, voice === 'both' ? .58 : .85);
    if (voice !== 'jennifer' || !played) layer(KITS.piano, false, voice === 'both' ? .42 : .9);
    return played;
  }

  function resetDone(fromBeat) {
    S.nextPass = null;
    for (const n of S.notes) n._done = n.s < fromBeat - 1e-6;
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
    const button = $('#play');
    button.textContent = playing ? '\u2016' : '\u25B6';
    button.classList.toggle('loading', loading);
    button.setAttribute('aria-busy', String(loading));
  }

  async function play(withCount = true) {
    if (S.playing) return;
    stopPreviews();
    S.loading = true;
    const seq = ++S.playSeq;
    const ctx = ensureCtx();
    // 先占位，防止连点两次开两条时间线（会出现两个声音同时响）
    S.playing = true;
    S.followRow?.cursor?.setAttribute('visibility','hidden'); S.followRow = null;
    const voice = S.voice, need = voicesFor(voice), pitches = currentPitches();
    if (withCount && S.countIn && !need.includes('piano')) need.push('piano');
    setPlayButton(true, ctx.state !== 'running' || need.some(v => !hasPitches(v, pitches)));
    const resumed = resumeAudio(ctx);
    await Promise.all(need.map(v => loadKit(v, pitches)));
    if (voice === 'jennifer' && !KITS.jennifer?.list.length) await loadKit('piano', pitches);
    if (seq !== S.playSeq || !S.playing) return;
    await resumed;
    if (seq !== S.playSeq || !S.playing) return;
    S.loading = false;
    if (S.loopB != null && (S.startBeat < S.loopA*S.bpb || S.startBeat >= loopEnd())) S.startBeat = S.loopA*S.bpb;
    S.fullPass = S.loopA != null && S.startBeat === S.loopA*S.bpb;
    S.startCtx = ctx.currentTime + 0.05;
    S.counting = withCount && S.countIn;
    if (S.counting) {
      const period = 60/S.bpm;
      for(let i=0;i<S.bpb;i++) metroClick(S.startCtx+i*period,i===0);
      emit(60+S.keyDoPc,S.startCtx,Math.min(.35,period*.7),'piano',0,0,S.scheduled);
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

  function seekBeat(b) {
    if (S.loading || S.counting) pause();
    if (S.loopB != null && (b < S.loopA*S.bpb || b >= loopEnd())) b = S.loopA*S.bpb;
    S.fullPass = b === S.loopA*S.bpb;
    S.startBeat = Math.max(0, Math.min(S.totalBeats, b));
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
        const faster = S.fullPass && $('#faster').checked && S.bpm < S.piece.bpm;
        const bpm = faster ? Math.min(S.bpm + 5, S.piece.bpm, 240) : S.bpm;
        const notes = S.notes.filter(n => n.s >= firstBeat && n.s < loopEnd() &&
          (n.s - firstBeat) * 60 / bpm < .12);
        for (const n of notes) fire(n, boundary + (n.s - firstBeat) * 60 / bpm, bpm);
        if (S.metro) metroClick(boundary, true);
        S.nextPass = { bpm, notes, clicked: S.metro };
      }
      if (secondsLeft <= 0) {
        const pass = S.nextPass;
        S.bpm = pass.bpm;
        S.startCtx = boundary;
        S.startBeat = firstBeat;
        resetDone(firstBeat);
        pass.notes.forEach(n => { n._done = true; });
        S.metroNext = firstBeat + Number(pass.clicked);
        S.fullPass = true;
        audioBeat = audioBeatNow();
        syncHud();
      }
    }
    const until = audioBeat + 0.3 * S.bpm / 60;
    if (S.metro) {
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
      if (n.s + n.d < audioBeat - 0.02) { n._done = true; continue; }
      if (n.s < audioBeat - 0.10 && Math.abs(n.s - S.startBeat) > 0.12) { n._done = true; continue; }
      n._done = true;
      fire(n, S.startCtx + (n.s - S.startBeat) * 60 / S.bpm);
    }
    if (audioBeat >= S.totalBeats && beatNow() >= S.totalBeats) {
      S.playSeq++;
      S.playing = false;
      S.startBeat = S.totalBeats;
      stopSched();
      cancelAnimationFrame(S.raf);
      setPlayButton(false);
      render();
    }
  }

  function renderTick() {
    if (!S.playing) return;
    render();
    if (S.loopB == null && beatNow() >= S.totalBeats && audioBeatNow() >= S.totalBeats) {
      scheduleTick();
      return;
    }
    S.raf = requestAnimationFrame(renderTick);
  }

  /* ---------------- 界面 ---------------- */
  function speedText(bpm) {
    if (isSheet()) return (bpm / S.piece.bpm).toFixed(2)+'×';
    const ratio = S.piece && S.piece.bpm ? (bpm / S.piece.bpm).toFixed(2) + '\u00d7 \u00b7 ' : '';
    return ratio + Math.round(V * bpm / 60) + ' px/s';
  }

  function syncHud() {
    $('#mastered').textContent = '已掌握 '+document.querySelectorAll('.mark[data-level="2"]').length+'/'+S.pieces.length;
    $('#title').textContent = S.piece.title;
    $('#sub').textContent = S.piece.no + ' \u00b7 ' + S.piece.meter + ' \u00b7 原速 ' + S.piece.bpm +
      ' \u00b7 ' + S.piece.noteCount + ' 音 \u00b7 ' + S.piece.bars + ' 小节' +
      (S.keyName ? ' \u00b7 ' + S.keyName + '\uff081=' + ['C','#C','D','bE','E','F','#F','G','bA','A','bB','B'][S.doPc] + '\uff09' : '');
    $('#bpm').value = S.bpm;
    if ($('#bpmn')) $('#bpmn').value = S.bpm;
    $('#speed').textContent = speedText(S.bpm);
    document.querySelectorAll('#seg button').forEach(b => b.classList.toggle('on', b.dataset.m === S.voice));
    document.querySelectorAll('#picks button').forEach(b => b.classList.toggle('on', b.dataset.no === String(S.piece.no)));
  }

  const PITCH_NAMES = ['C','bD','D','bE','E','F','#F','G','bA','A','bB','B'];

  function fillKeys() {
    const sel = $('#key');
    sel.innerHTML = PITCH_NAMES.map((n, i) => '<option value="' + i + '">' + n + '</option>').join('');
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
    $('#faster').disabled = !active;
    for(const row of S.rows) for(const bar of row.bars)
      bar.area.classList.toggle('selected',S.loopA != null && bar.i >= S.loopA && bar.i <= (S.loopB ?? S.loopA));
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
      S.mask = e.target.value; remember('mask',S.mask); build(); render();
    };
    const count = $('#countIn');
    count.setAttribute('aria-pressed',String(S.countIn));
    count.onclick = () => {
      S.countIn = !S.countIn; remember('count',S.countIn?'1':'0');
      count.setAttribute('aria-pressed',String(S.countIn));
    };
    $('#loop').onclick = () => {
      if (S.playing) pause();
      S.selectLoop = !S.selectLoop && S.loopB == null;
      S.loopA = S.loopB = null; updateLoop();
    };
    const score = $('#score');
    function peek(event,visible) {
      if(S.mask !== 'reveal' || !event.target.hasAttribute('data-i')) return;
      score.querySelectorAll('[data-i="'+event.target.dataset.i+'"]').forEach(el => el.classList.toggle('peek',visible));
    }
    score.onpointerover = e => peek(e,true);
    score.onpointerout = e => peek(e,false);
    score.onclick = e => {
      if (!isSheet()) return;
      const {bar,beat} = scorePoint(e);
      if (S.selectLoop) { selectBar(bar); return; }
      const note = S.notes[e.target.dataset.i];
      const running = S.playing && !S.counting && !S.loading;
      seekBeat(note ? note.s : beat);
      if(note && !running) window.SMF.note(note.p,Math.min(1.2,note.d*60/S.bpm));
    };
  }

  function wire() {
    wirePractice();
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
      S.syncMs = 0;
      $('#sync').value = 0;
      $('#syncv').textContent = '0 ms';
      save();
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
      S.metroNext = null;
      try { localStorage.setItem('smf2.metro', S.metro ? '1' : '0'); } catch (e) { }
    });

    $('#play').addEventListener('click', async () => {
      if (S.playing) { pause(); return; }
      if (S.startBeat >= S.totalBeats) seekBeat(0);
      resetDone(S.startBeat);
      await play();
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
        if (S.piece) mem[String(S.piece.no)] = nv;
        localStorage.setItem('smf2.bpm', JSON.stringify(mem));
      } catch (e) { }
      $('#bpm').value = nv;
      if ($('#bpmn')) $('#bpmn').value = nv;
      $('#speed').textContent = speedText(nv);
      render();
    }
    $('#bpm').addEventListener('input', e => setBpm(+e.target.value));
    if ($('#bpmn')) {
      $('#bpmn').addEventListener('change', e => setBpm(+e.target.value));
      $('#bpmn').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
    }

    document.querySelectorAll('#seg button').forEach(b => b.addEventListener('click', async () => {
      const was = S.playing, beat = was && !S.loading && !S.counting ? beatNow() : S.startBeat;
      S.voice = b.dataset.m;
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
    $('#zoom').addEventListener('input', e => { S.scale = +e.target.value; applyScale(); render(); save(); });
    $('#sync').addEventListener('input', e => {
      S.syncMs = +e.target.value;
      $('#syncv').textContent = (S.syncMs > 0 ? '+' : '') + S.syncMs + ' ms';
      save(); render();
    });

    // 音画校准面板
    const pad = $('#syncpad'), mask = $('#syncmask'), sbtn = $('#syncbtn');
    const openPad = v => {
      if (!pad) return;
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
        if (S.selectLoop) selectBar(scorePoint(e).bar);
        else seekBeat(beatAtX(e.clientX));
      }
      if (wasPlaying) { resetDone(S.startBeat); play(false); }
    });
    stage.addEventListener('pointercancel', () => { dragging = false; stage.classList.remove('drag'); });
    stage.addEventListener('dragstart', e => e.preventDefault());
    stage.addEventListener('selectstart', e => e.preventDefault());
    stage.addEventListener('contextmenu', e => e.preventDefault());

    window.addEventListener('resize', () => { build(); render(); });
    window.addEventListener('keydown', e => {
      if (e.code === 'Escape' && pad && pad.classList.contains('open')) { openPad(false); return; }
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); $('#play').click(); }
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
    ensure() {
      const ctx = ensureCtx();
      void resumeAudio(ctx);
      return ctx;
    },
    voice: () => S.voice,
    bpm: () => S.bpm,
    doPc: () => S.doPc || 0,
    activeMidi: () => S.activeMidi,
    subscribe(fn) {
      if (typeof fn !== 'function') return () => { };
      SUBS.add(fn);
      return () => SUBS.delete(fn);
    },
    kits: () => ({
      piano: (KITS.piano && KITS.piano.list.length) || 0,
      jennifer: (KITS.jennifer && KITS.jennifer.list.length) || 0,
    }),
    async note(midi, dur) {
      const seq = S.previewSeq;
      const ctx = ensureCtx();
      const resumed = resumeAudio(ctx), voice = S.voice;
      await Promise.all(voicesFor(voice).map(v => loadKit(v, [midi])));
      if (voice === 'jennifer' && !KITS.jennifer.list.length) await loadKit('piano', [midi]);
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

  boot().then(() => {
    fillKeys(); wire(); applyScale(); render(); prepareAudio();
    if (/debug=1/.test(location.search)) debugDump();
    if (/auto=1/.test(location.search)) autoTest();
    if (/kittest=1/.test(location.search)) kitTest();
  })
    .catch(err => {
      document.body.insertAdjacentHTML('afterbegin',
        '<pre style="color:#b00;padding:12px;font:12px monospace">载入失败：' + err.message + '</pre>');
    });
})();
