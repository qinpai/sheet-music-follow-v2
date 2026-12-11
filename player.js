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
  const LYR_Y = Y_BOTTOM + 42;
  const STAFF_TOP = Y_BOTTOM - 4 * SP;
  const PAD = 54;           // 顶部留白，容下高音区向上的符干与符杠
  const MID_Y = Y_BOTTOM - 2 * SP;

  const DEG_STEP = { 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' };
  const DEG_NAME = { '1': 'do', '2': 're', '3': 'mi', '4': 'fa', '5': 'sol', '6': 'la', '7': 'ti' };
  const PC = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]];
  const SHARP = new Set([1, 3, 6, 8, 10]);

  const S = {
    pieces: null, notesDb: null, piece: null, notes: [], bpm: 100, scale: 1,
    voice: 'piano', labelMode: 'fixed', playing: false, startCtx: 0, startBeat: 0, syncMs: 0,
    metro: false, metroNext: null,
    totalBeats: 0, bpb: 2, raf: 0, schedTimer: 0, playSeq: 0, scheduled: [],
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
    return (Math.floor(midi / 12) - 1) * 7 + pc[0];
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
    $('#picks').innerHTML = S.pieces.map(x =>
      '<button data-no="' + x.no + '" class="' + (String(Number(x.no)) === String(Number(want)) ? 'on' : '') + '">' + x.no + ' ' + x.title + '</button>'
    ).join('');
    $('#picks').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) { history.replaceState(null, '', '?p=' + b.dataset.no); load(b.dataset.no); }
    });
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
    S.playSeq++;
    stopSched();
    if (S.playing) { S.playing = false; try { stopAudio(); } catch (e) { } }
    cancelAnimationFrame(S.raf);
    if ($('#play')) $('#play').textContent = '\u25B6';
    S.piece = S.pieces.find(x => String(Number(x.no)) === String(Number(no))) || S.pieces[0];
    S.notes = notesOf(S.piece.no).filter(x => x && x.p)
      .slice().sort((a, b) => a.s - b.s).map(n => ({ p: n.p, s: n.s, d: n.d, _done: false }));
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
    S.bpb = S.piece.bpb || 2;
    build(); syncHud(); seekBeat(0); applyScale(); render(); notifyState();
  }

  /* ---------------- 排版 ---------------- */
  function build() {
    S.curIndex = -1;
    const W = XL + V * S.totalBeats + 140;
    const H = LYR_Y + 26 + PAD;
    const svg = $('#score');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.innerHTML = '';
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('transform', 'translate(0,' + PAD + ')');
    svg.appendChild(g);
    const add = (tag, a, text) => {
      const el = document.createElementNS(NS, tag);
      for (const k in a) el.setAttribute(k, a[k]);
      if (text != null) el.textContent = text;
      g.appendChild(el);
      return el;
    };

    for (let i = 0; i < 5; i++)
      add('line', { x1: XL - 64, y1: Y_BOTTOM - i * SP, x2: W - 24, y2: Y_BOTTOM - i * SP, class: 'staff' });
    // 谱号用 Bravura（SMuFL）：字号 = 4 个间(4*SP)，基线落在 G 线（下往上第二条线）
    add('text', { x: XL - 60, y: Y_BOTTOM - SP, class: 'clef' }, '\u{1D11E}');

    const bars = Math.ceil(S.totalBeats / S.bpb);
    for (let b = 1; b <= bars; b++) {
      // 小节线画在小节边界，但要向左让出符头的位置，不能压在下小节第一个音符的符头上
      const xb = XL + V * Math.min(b * S.bpb, S.totalBeats);
      const x = b === bars ? xb : xb - 12;
      if (b === bars) {
        add('line', { x1: x - 4.5, y1: STAFF_TOP, x2: x - 4.5, y2: Y_BOTTOM, class: 'bar' });
        add('line', { x1: x, y1: STAFF_TOP, x2: x, y2: Y_BOTTOM, class: 'bar-thick' });
      } else {
        add('line', { x1: x, y1: STAFF_TOP, x2: x, y2: Y_BOTTOM, class: 'bar' });
      }
    }

    S.geo = [];
    S.notes.forEach((n, i) => {
      S.geo.push({ i, x: XL + V * n.s, y: yOf(n.p), s: n.s, d: n.d, up: null });
    });

    // 符杠分组：同小节、同一拍内、首尾相接的短音符（八分与十六分）。
    // 规则来自原谱（03 第3 小节四个八分分成两条符杠）：符杠只跨一拍，跨拍不连。
    const groups = [];
    let cur = [];
    S.notes.forEach((n, i) => {
      const bar = Math.floor(n.s / S.bpb + 1e-6);
      const beat = Math.floor(n.s + 1e-6);
      const prev = cur[cur.length - 1];
      if (n.d <= 0.5 + 1e-6) {
        const contiguous = prev ? Math.abs(prev.s + prev.d - n.s) < 1e-6 : false;
        if (cur.length && (prev.bar !== bar || prev.beat !== beat || !contiguous)) { groups.push(cur); cur = []; }
        cur.push({ i, bar, beat, s: n.s, d: n.d });
      } else if (cur.length) { groups.push(cur); cur = []; }
    });
    if (cur.length) groups.push(cur);

    // 符头 / 加线 / 变音记号 / 附点
    S.notes.forEach((n, i) => {
      const gx = S.geo[i].x, gy = S.geo[i].y;
      const d = diatonic(n.p);
      for (let k = 28; k >= d; k -= 2)
        add('line', { x1: gx - 13, y1: Y_BOTTOM - (k - D_E4) * (SP / 2), x2: gx + 13, y2: Y_BOTTOM - (k - D_E4) * (SP / 2), class: 'ledger', 'data-i': i });
      for (let k = 40; k <= d; k += 2)
        add('line', { x1: gx - 13, y1: Y_BOTTOM - (k - D_E4) * (SP / 2), x2: gx + 13, y2: Y_BOTTOM - (k - D_E4) * (SP / 2), class: 'ledger', 'data-i': i });

      add('ellipse', {
        cx: gx, cy: gy, rx: n.d >= 3.9 ? 9.2 : 8, ry: 5.7, 'data-i': i,
        class: n.d >= 1.98 ? 'head hollow nh' : 'head nh',
        transform: n.d >= 3.9 ? '' : ('rotate(-13 ' + gx + ' ' + gy + ')'),
      });
      if (isDotted(n.d)) {
        const onLine = (d % 2) === 0;
        add('circle', { cx: gx + 12.5, cy: onLine ? gy - 3.5 : gy, r: 1.9, class: 'dot', 'data-i': i });
      }
      if (SHARP.has(((n.p % 12) + 12) % 12)) add('text', { x: gx - 14, y: gy + 5, class: 'acc', 'data-i': i }, '\u266F');
    });

    const stemX = (g, up) => g.x + (up ? 6.6 : -6.6);

    // 符杠
    S.beamOf = {};
    const BEAM_GAP = 5.4;   // 两层符杠之间的距离
    groups.forEach((grp, gi) => {
      if (grp.length < 2) return;
      const ys = grp.map(o => S.geo[o.i].y);
      const avg = ys.reduce((a, b) => a + b, 0) / ys.length;
      const up = avg > MID_Y;
      // 组内出现十六分音符时用两层符杠
      const ends = grp.map(o => { const gg = S.geo[o.i]; return up ? gg.y - 3.6 * SP : gg.y + 3.6 * SP; });
      let ty = up ? Math.min(...ends) : Math.max(...ends);
      const lim = 4.6 * SP;
      ty = up ? Math.max(ty, Math.max(...ys) - lim) : Math.min(ty, Math.min(...ys) + lim);
      const ty2 = up ? ty - BEAM_GAP : ty + BEAM_GAP;   // 第二层符杠在远离符头的一侧
      grp.forEach(o => {
        const gg = S.geo[o.i];
        const n = S.notes[o.i];
        gg.up = up;
        // 十六分音符的符干要穿过第一层符杠、顶到第二层
        const tip = (n.d <= 0.26) ? ty2 : ty;
        add('line', { x1: stemX(gg, up), y1: gg.y + (up ? -3 : 3), x2: stemX(gg, up), y2: tip, class: 'stem', 'data-i': o.i });
        S.beamOf[o.i] = gi;
      });
      for (let k = 0; k + 1 < grp.length; k++) {
        const a = S.geo[grp[k].i], b = S.geo[grp[k + 1].i];
        add('path', { d: 'M' + stemX(a, up) + ' ' + ty + ' L' + stemX(b, up) + ' ' + ty, class: 'beam', 'data-beam': gi, 'data-i': grp[k].i });
        if (S.notes[grp[k].i].d <= 0.26 && S.notes[grp[k + 1].i].d <= 0.26) {
          add('path', { d: 'M' + stemX(a, up) + ' ' + ty2 + ' L' + stemX(b, up) + ' ' + ty2, class: 'beam', 'data-beam': gi, 'data-i': grp[k].i });
        }
      }
      // 孤立十六分音符（前后均非十六分）补短副符杠
      for (let k = 0; k < grp.length; k++) {
        if (S.notes[grp[k].i].d > 0.26) continue;
        const left16 = k > 0 && S.notes[grp[k - 1].i].d <= 0.26;
        const right16 = k + 1 < grp.length && S.notes[grp[k + 1].i].d <= 0.26;
        if (!left16 && !right16) {
          const sx = stemX(S.geo[grp[k].i], up);
          const dir = k === 0 ? 1 : -1;
          add('path', { d: 'M' + sx + ' ' + ty2 + ' L' + (sx + dir * 12) + ' ' + ty2, class: 'beam', 'data-beam': gi, 'data-i': grp[k].i });
        }
      }
    });

    // 单音符的符干与符尾（全音符 d>=3.9 不画符干）
    S.notes.forEach((n, i) => {
      const gg = S.geo[i];
      if (gg.up !== null || n.d >= 3.9) return;
      const up = gg.y > MID_Y + 0.1;
      gg.up = up;
      const sx = stemX(gg, up), len = 3.5 * SP;
      const tip = up ? gg.y - len : gg.y + len;
      add('line', { x1: sx, y1: gg.y + (up ? -3 : 3), x2: sx, y2: tip, class: 'stem', 'data-i': i });
      const flags = n.d <= 0.26 ? 2 : (n.d <= 0.76 ? 1 : 0);
      for (let fi = 0; fi < flags; fi++) {
        const dir = up ? 1 : -1;
        const fy = tip + fi * 6 * dir;
        add('path', {
          d: 'M' + sx + ' ' + fy + ' c 8 ' + (5 * dir) + ', 10 ' + (12 * dir) + ', 3 ' + (18 * dir) +
             ' c 6 ' + (-6 * dir) + ', 4 ' + (-12 * dir) + ', -1 ' + (-9 * dir),
          class: 'flag', 'data-i': i,
        });
      }
    });

    // 休止符
    const starts = new Set(S.notes.map(n => Math.round(n.s * 100) / 100));
    for (let b = 0; b < S.totalBeats; b++) {
      if (starts.has(b)) continue;
      const prev = S.notes.filter(n => n.s < b - 1e-6).pop();
      if (prev && prev.s + prev.d > b + 1e-6) continue;
      const x = XL + V * b;
      add('path', {
        d: 'M' + (x - 3) + ' ' + (Y_BOTTOM - 21) + ' l 6 6 q -7 6 0 12 l -6 -6 q 6 -6 0 -12 z',
        class: 'rest',
      });
    }

    // 唱名
    S.notes.forEach((n, i) => {
      const sf = solfaOf(n.p);
      const cx = XL + V * n.s;
      add('text', { x: cx, y: LYR_Y, class: 'lyr', 'data-i': i }, sf.name);
      const cnt = Math.min(2, Math.abs(sf.oct));
      for (let k = 0; k < cnt; k++) {
        add('circle', {
          cx: cx + (k - (cnt - 1) / 2) * 4.6,
          cy: sf.oct > 0 ? LYR_Y - 14 : LYR_Y + 4,
          r: 1.5, class: 'od', 'data-i': i,
        });
      }
    });

    S.width = W;
    S.height = H;
  }

  /* ---------------- 缩放与位置 ---------------- */
  function applyScale() {
    const base = $('#stage').clientWidth < 520 ? 0.72 : 1;
    S.sc = base * S.scale;
    const svg = $('#score');
    svg.setAttribute('width', S.width * S.sc);
    svg.setAttribute('height', S.height * S.sc);
    $('#stage').style.height = Math.round(S.height * S.sc + 12) + 'px';
  }

  function audioBeatNow() {
    if (!S.playing || !S.ctx) return S.startBeat;
    return S.startBeat + (S.ctx.currentTime - S.startCtx) * S.bpm / 60;
  }

  function beatNow() {
    if (!S.playing || !S.ctx) return S.startBeat;
    const ctx = S.ctx;
    const lat = (ctx.outputLatency || ctx.baseLatency || 0) + S.syncMs / 1000;
    return S.startBeat + (ctx.currentTime - S.startCtx - lat) * S.bpm / 60;
  }

  function render() {
    const beat = Math.max(0, Math.min(S.totalBeats, beatNow()));
    S.off = (XL + V * beat) * S.sc - XL * S.sc;
    $('#line').style.left = (XL * S.sc) + 'px';
    $('#score').style.transform = 'translate3d(' + (-S.off) + 'px,0,0)';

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
    const bg = S.beamOf && S.beamOf[idx];
    if (bg !== undefined) {
      // 连在一起的音符整组点亮：同一条符杠下的所有音符 + 全部符杠段
      Object.keys(S.beamOf).forEach(k => {
        if (S.beamOf[k] === bg) svg.querySelectorAll('[data-i="' + k + '"]').forEach(e => e.classList.add('on'));
      });
      svg.querySelectorAll('[data-beam="' + bg + '"]').forEach(e => e.classList.add('on'));
    } else {
      svg.querySelectorAll('[data-i="' + idx + '"]').forEach(e => e.classList.add('on'));
    }
  }

  function fmtTime(beat) {
    const sec = beat * 60 / S.bpm, m = Math.floor(sec / 60), s = sec - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  /* ---------------- 音频 ---------------- */
  const KITS = {};
  function ensureCtx() {
    if (!S.ctx) S.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (S.ctx.state === 'suspended') S.ctx.resume();
    return S.ctx;
  }

  const ONSET = new WeakMap();
  function onsetOf(buf) {
    if (ONSET.has(buf)) return ONSET.get(buf);
    let at = 0;
    try {
      const d = buf.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
      const th = peak * 0.02;
      for (let i = 0; i < d.length; i++) { if (Math.abs(d[i]) > th) { at = i / buf.sampleRate; break; } }
      at = Math.max(0, at - 0.005);          // 留 5 ms 起音
    } catch (e) { }
    ONSET.set(buf, at);
    return at;
  }

  /* 采样库按需增量加载：各声库精确匹配已有音域，避免 404 请求 */
  const KIT_RANGES = {
    piano: [45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75],
    jennifer: Array.from({ length: 36 }, (_, i) => 48 + i),
    chengu: Array.from({ length: 46 }, (_, i) => 36 + i),
  };
  async function loadKit(voice) {
    const kit = KITS[voice] || (KITS[voice] = { bufs: new Map(), list: [], _q: Promise.resolve() });
    const need = KIT_RANGES[voice] || KIT_RANGES.jennifer;
    kit._q = kit._q.then(async () => {
      const ctx = ensureCtx();
      const queue = need.filter(p => !kit.bufs.has(p));
      let i = 0;
      const worker = async () => {
        while (i < queue.length) {
          const p = queue[i++];
          const url = voice === 'piano' ? 'samples/piano/' + p + '.mp3' : 'samples/' + voice + '/' + p + '.wav';
          try {
            const r = await fetch(url);
            if (!r.ok) throw new Error(url + ' ' + r.status);
            const b = await ctx.decodeAudioData(await r.arrayBuffer());
            onsetOf(b);
            kit.bufs.set(p, b);
          } catch (e) { }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      kit.list = [...kit.bufs.keys()].sort((a, b) => a - b);
    }).catch(() => { });
    await kit._q;
    return kit;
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
  function pickVocalSample(kit, midi) {
    if (!S.doPc) return nearest(kit.list, midi);
    const degPc = (((midi - S.doPc) % 12) + 12) % 12;
    return pickByDegree(kit.list, degPc, midi);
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
  function fire(n, when) {
    const ctx = S.ctx;
    const durSec = Math.max(0.09, n.d * 60 / S.bpm);
    STATS.fired++;
    const dms = (when - ctx.currentTime) * 1000;
    if (dms < 0) { STATS.late++; STATS.worst = Math.min(STATS.worst, dms); }
    if (dms < -150) return;                       // 迟到太多就丢掉，避免一次性堆叠
    const t0 = Math.max(ctx.currentTime + 0.004, when);
    pruneScheduled(ctx.currentTime);
    const playBuf = (buf, rate, gain, gate) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate;
      const off = onsetOf(buf);
      const avail = Math.max(0.06, (buf.duration - off) / rate);
      const g = ctx.createGain();
      const hold = Math.max(0.06, Math.min(avail, gate));
      const atk = 0.006, rel = Math.min(0.06, hold * 0.45);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(gain, t0 + atk);
      g.gain.setValueAtTime(gain, t0 + Math.max(atk + 0.001, hold - rel));
      g.gain.linearRampToValueAtTime(0, t0 + hold + 0.004);
      src.connect(g); g.connect(master());
      src.start(t0, off);
      src.stop(t0 + hold + 0.02);
      S.scheduled.push({ src, g, end: t0 + hold + 0.03 });
    };
    if (S.voice !== 'piano') {
      const kit = KITS[S.voice === 'chengu' ? 'chengu' : 'jennifer'];
      if (kit && kit.list.length) {
        const p = pickVocalSample(kit, n.p);
        const b = kit.bufs.get(p);
        if (b) playBuf(b, Math.pow(2, (n.p - p) / 12), 0.9, durSec * 0.95);
      }
    }
    if (S.voice === 'both' || S.voice === 'piano') {
      const kit = KITS.piano;
      if (kit && kit.bufs.size) {
        const p = nearest(kit.list, n.p);
        const b = kit.bufs.get(p);
        if (b) playBuf(b, Math.pow(2, (n.p - p) / 12), S.voice === 'piano' ? 0.95 : 0.42, durSec + 0.25);
      }
    }
  }

  function resetDone(fromBeat) {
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

  async function play() {
    if (S.playing) return;
    const seq = ++S.playSeq;
    const ctx = ensureCtx();
    // 先占位，防止连点两次开两条时间线（会出现两个声音同时响）
    S.playing = true;
    $('#play').textContent = '\u2016';
    try { if (ctx.state !== 'running') await ctx.resume(); } catch (e) { }
    if (seq !== S.playSeq || !S.playing) return;
    const need = S.voice === 'both' ? ['jennifer', 'piano'] : [S.voice];
    await Promise.all(need.map(loadKit).map(p => Promise.resolve(p).catch(() => null)));
    if (seq !== S.playSeq || !S.playing) return;
    try { if (ctx.state !== 'running') await ctx.resume(); } catch (e) { }
    if (seq !== S.playSeq || !S.playing) return;
    S.startCtx = ctx.currentTime + 0.12;
    S.startBeat = Math.min(S.startBeat, S.totalBeats);
    S.metroNext = null;
    resetDone(S.startBeat);
    S.playing = true;
    $('#play').textContent = '\u2016';
    stopSched();
    scheduleTick();
    S.schedTimer = setInterval(scheduleTick, 25);
    cancelAnimationFrame(S.raf);
    S.raf = requestAnimationFrame(renderTick);
  }

  /* 仅淡出已排程的播放声部，不静音总输出 MG，避免切速/拖动时吞掉下一音或静音小钢琴 */
  function stopAudio() {
    const ctx = S.ctx, now = ctx ? ctx.currentTime : 0;
    for (const v of S.scheduled) {
      try {
        v.g.gain.cancelScheduledValues(now);
        v.g.gain.setValueAtTime(Math.max(0.0001, v.g.gain.value), now);
        v.g.gain.linearRampToValueAtTime(0.0001, now + 0.025);
        v.src.stop(now + 0.03);
      } catch (e) { }
    }
    S.scheduled = [];
  }

  function pause() {
    const b = Math.max(0, Math.min(beatNow(), S.totalBeats));
    S.playSeq++;
    S.playing = false;
    S.startBeat = b;
    stopSched();
    stopAudio();
    cancelAnimationFrame(S.raf);
    $('#play').textContent = '\u25B6';
    render();
  }

  function seekBeat(b) {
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
    const audioBeat = audioBeatNow();
    const until = audioBeat + 0.3 * S.bpm / 60;
    if (S.metro) {
      if (S.metroNext === null || S.metroNext < audioBeat - 0.05) {
        S.metroNext = Math.ceil(Math.max(0, audioBeat) - 1e-6);
      }
      while (S.metroNext <= until + 1e-6 && S.metroNext < S.totalBeats - 1e-6) {
        const at = S.startCtx + (S.metroNext - S.startBeat) * 60 / S.bpm;
        metroClick(at, Math.round(S.metroNext) % S.bpb === 0);
        S.metroNext++;
      }
    }
    for (const n of S.notes) {
      if (n._done || n.s > until) continue;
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
      $('#play').textContent = '\u25B6';
      render();
    }
  }

  function renderTick() {
    if (!S.playing) return;
    render();
    if (beatNow() >= S.totalBeats && audioBeatNow() >= S.totalBeats) {
      scheduleTick();
      return;
    }
    S.raf = requestAnimationFrame(renderTick);
  }

  /* ---------------- 界面 ---------------- */
  function speedText(bpm) {
    const ratio = S.piece && S.piece.bpm ? (bpm / S.piece.bpm).toFixed(2) + '\u00d7 \u00b7 ' : '';
    return ratio + Math.round(V * bpm / 60) + ' px/s';
  }

  function syncHud() {
    $('#title').textContent = S.piece.title;
    $('#sub').textContent = S.piece.no + ' \u00b7 ' + S.piece.meter + ' \u00b7 原速 ' + S.piece.bpm +
      ' \u00b7 ' + S.piece.noteCount + ' 音 \u00b7 ' + S.piece.bars + ' 小节' +
      (S.keyName ? ' \u00b7 ' + S.keyName + '\uff081=' + ['C','#C','D','bE','E','F','#F','G','bA','A','bB','B'][S.doPc] + '\uff09' : '');
    $('#bpm').value = S.bpm;
    if ($('#bpmn')) $('#bpmn').value = S.bpm;
    if ($('#bpmv')) $('#bpmv').textContent = S.bpm;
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
    });
  }

  function wire() {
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
      const at0 = parseFloat(atQ) || 0;
      S.curIndex = -2;
      applyScale();
      S.startBeat = at0;
      S.off = (XL + V * at0) * S.sc - XL * S.sc;
      $('#score').style.transform = 'translate3d(' + (-S.off) + 'px,0,0)';
      paintAt(at0);
    }
    // 调试/截图用：?sync=1 直接展开音画校准面板
    if (new URLSearchParams(location.search).get('sync') === '1') {
      const p0 = $('#syncpad'), m0 = $('#syncmask');
      if (p0) p0.classList.add('open');
      if (m0) m0.classList.add('open');
    }
    function setBpm(v) {
      const nv = Math.max(30, Math.min(240, Math.round(+v || S.bpm)));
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
      if ($('#bpmv')) $('#bpmv').textContent = nv;
      $('#speed').textContent = speedText(nv);
      render();
    }
    $('#bpm').addEventListener('input', e => setBpm(+e.target.value));
    if ($('#bpmn')) {
      $('#bpmn').addEventListener('change', e => setBpm(+e.target.value));
      $('#bpmn').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
    }

    document.querySelectorAll('#seg button').forEach(b => b.addEventListener('click', async () => {
      const was = S.playing, beat = S.playing ? beatNow() : S.startBeat;
      S.voice = b.dataset.m;
      syncHud();
      notifyState();
      if (was) {
        S.playSeq++;
        stopSched();
        stopAudio();
        cancelAnimationFrame(S.raf);
        S.playing = false;
        S.startBeat = Math.max(0, Math.min(beat, S.totalBeats));
        resetDone(S.startBeat);
        await play();
      }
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
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      dragging = true; moved = false; wasPlaying = S.playing;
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
      seekBeat(downBeat - dx / S.sc / V);
    });
    stage.addEventListener('pointerup', e => {
      if (!dragging) return;
      dragging = false; stage.classList.remove('drag');
      if (!moved) seekBeat(beatAtX(e.clientX));
      if (wasPlaying) { resetDone(S.startBeat); play(); }
    });
    stage.addEventListener('pointercancel', () => { dragging = false; stage.classList.remove('drag'); });
    stage.addEventListener('dragstart', e => e.preventDefault());
    stage.addEventListener('selectstart', e => e.preventDefault());
    stage.addEventListener('contextmenu', e => e.preventDefault());

    window.addEventListener('resize', () => { applyScale(); render(); });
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
      'i=' + i + ' midi=' + n.p + ' d=' + diatonic(n.p) + ' y=' + yOf(n.p) + ' x=' + (XL + V * n.s) +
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
    ensure: ensureCtx,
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
      chengu: (KITS.chengu && KITS.chengu.list.length) || 0
    }),
    async note(midi, dur) {
      const ctx = ensureCtx();
      if (ctx.state !== 'running') { try { await ctx.resume(); } catch (e) { } }
      const has = v => !!(KITS[v] && KITS[v].bufs.size);
      const vocal = S.voice === 'chengu' ? 'chengu' : 'jennifer';
      // 没有任何可发声音源时先等钢琴载入（11 个文件，很快），保证第一次按键就有声
      if ((S.voice === 'piano' || S.voice === 'both') && !has('piano')) await loadKit('piano').catch(() => null);
      else if (S.voice !== 'piano' && !has(vocal) && !has('piano')) await loadKit('piano').catch(() => null);
      // 人声若尚未载入则后台补载，不阻塞本次按键
      if (S.voice !== 'piano' && !has(vocal)) loadKit(vocal).catch(() => null);
      const d = Math.max(0.08, dur || 1.1);
      const t0 = ctx.currentTime + 0.012;
      const one = (kit, p, gain, gate) => {
        const b = kit && kit.bufs.get(p);
        if (!b) return false;
        const rate = Math.pow(2, (midi - p) / 12);
        const off = onsetOf(b);
        const avail = Math.max(0.06, (b.duration - off) / rate);
        const src = ctx.createBufferSource();
        src.buffer = b;
        src.playbackRate.value = rate;
        const g = ctx.createGain();
        const hold = Math.max(0.08, Math.min(avail, gate));
        const atk = 0.005, rel = Math.min(0.12, hold * 0.4);
        g.gain.setValueAtTime(0, t0);
        g.gain.linearRampToValueAtTime(gain, t0 + atk);
        g.gain.setValueAtTime(gain, t0 + Math.max(atk + 0.001, hold - rel));
        g.gain.linearRampToValueAtTime(0, t0 + hold + 0.02);
        src.connect(g); g.connect(master());
        src.start(t0, off); src.stop(t0 + hold + 0.05);
        return true;
      };
      let ok = false;
      if (S.voice !== 'piano') {
        const k = KITS[vocal];
        if (k && k.bufs.size) ok = one(k, pickVocalSample(k, midi), S.voice === 'both' ? 0.55 : 0.9, d) || ok;
      }
      if (S.voice === 'both' && KITS.piano && KITS.piano.bufs.size) {
        ok = one(KITS.piano, nearest(KITS.piano.list, midi), 0.5, d + 0.3) || ok;
      }
      // 兜底：所选音色的样本还没到（或没有），这一下就用钢琴发声，不出现“按了没反应”
      if (!ok && KITS.piano && KITS.piano.bufs.size) {
        ok = one(KITS.piano, nearest(KITS.piano.list, midi), 0.95, d + 0.3) || ok;
      }
      return ok;
    }
  };

  /* 采样覆盖自检：?kittest=1 时先载第 8 首（只用 C E G），再换第 18 首（含 F/A/B），
     检查后者的音高是否仍落在自己的采样上（修复前会被邻近音顶替）。 */
  async function kitTest() {
    const wait = ms => new Promise(r => setTimeout(r, ms));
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

  boot().then(() => { fillKeys(); wire(); applyScale(); render(); if (/debug=1/.test(location.search)) debugDump(); if (/auto=1/.test(location.search)) autoTest(); if (/kittest=1/.test(location.search)) kitTest(); })
    .catch(err => {
      document.body.insertAdjacentHTML('afterbegin',
        '<pre style="color:#b00;padding:12px;font:12px monospace">载入失败：' + err.message + '</pre>');
    });
})();
