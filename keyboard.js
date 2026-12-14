/* 小钢琴：C3(48) – B5(83)，三个八度。
 * 只操作 #kb；样式从本文件注入 <style id="kb-style">；发声一律走 window.SMF。
 * 不创建 AudioContext，不写入页面全局变量之外的任何东西。 */
(function () {
  'use strict';

  var kb = document.getElementById('kb');
  if (!kb) return;
  var section = document.getElementById('keys');

  /* ---------------- 音高表 ---------------- */
  /* C3(48) – B5(83)，三个八度；手机上一排放不下，横向滑动查看 */
  var WHITE = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83];
  var SOL = { 0: 'do', 2: 're', 4: 'mi', 5: 'fa', 7: 'sol', 9: 'la', 11: 'ti' };
  /* 黑键唱名：人声样本用的是 Sotorrio 十二音唱名，黑键不是\u201c升do\u201d，而是 ga/nu/jur/ki/pe，
     标出来的字必须与人声实际唱的字一致，否则就是\u201c标 do 唱 ga\u201d */
  var SOL_ACC = { 1: 'ga', 3: 'nu', 6: 'jur', 8: 'ki', 10: 'pe' };
  var NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var curDoPc = 0;
  function pitchName(midi) {
    return NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }
  function solfege(midi, doPc) {
    var rel = midi - (doPc || 0);
    var pc = ((rel % 12) + 12) % 12;
    return SOL[pc] || SOL_ACC[pc] || '';
  }

  /* 黑键：紧贴某个白键的右侧边界；after = 左侧白键在 WHITE 中的下标 */
  var BLACK = [
    { midi: 49, after: 0 }, { midi: 51, after: 1 },
    { midi: 54, after: 3 }, { midi: 56, after: 4 }, { midi: 58, after: 5 },
    { midi: 61, after: 7 }, { midi: 63, after: 8 },
    { midi: 66, after: 10 }, { midi: 68, after: 11 }, { midi: 70, after: 12 },
    { midi: 73, after: 14 }, { midi: 75, after: 15 },
    { midi: 78, after: 17 }, { midi: 80, after: 18 }, { midi: 82, after: 19 }
  ];

  /* ---------------- 样式（注入 <head>） ---------------- */
  var CSS = [
    '#keys{position:relative;flex:none;padding:5px calc(12px + var(--sar, 0px)) 9px calc(12px + var(--sal, 0px));background:var(--page);overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch}',
    '#keys.folded{padding-top:3px;padding-bottom:4px}',
    '#keys.folded .kbc{margin:0;min-height:24px}',
    '#keys::-webkit-scrollbar{display:none}',
    '#keys .kbc{display:flex;align-items:center;gap:6px;line-height:1;margin:0 0 5px;min-height:26px}',
    '#keys .kbt{font:11px/1 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:var(--dim);letter-spacing:.02em;white-space:nowrap}',
    '#keys .kb-octs{display:none;align-items:center;gap:4px}',
    '#keys.scrollable .kb-octs{display:inline-flex}',
    '#keys .kb-octs button{padding:3px 7px;min-height:24px;font:600 10px/1 ui-monospace,SFMono-Regular,Menlo,monospace;border-radius:999px;border:1px solid var(--edge);background:var(--paper);color:var(--dim);cursor:pointer}',
    '#keys .kb-octs button.on{background:var(--ink);color:#fff;border-color:var(--ink)}',
    '#keys .kbr{margin-left:auto;font:10px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#a2967c;white-space:nowrap}',
    '.kb{position:relative;display:flex;flex-wrap:nowrap;flex:none;min-width:0;height:136px;background:#E7DFCC;',
    '  border:1px solid var(--line);border-radius:7px;overflow:hidden;-webkit-tap-highlight-color:transparent;',
    '  box-shadow:0 1px 0 rgba(43,43,43,.05),0 8px 18px -14px rgba(43,43,43,.6)}',
    '.kb .key{cursor:pointer;touch-action:pan-y;user-select:none;-webkit-user-select:none}',
    '.kb .wk{position:relative;flex:1 1 0;min-width:0;display:flex;flex-direction:column;',
    '  justify-content:flex-end;align-items:center;padding:0 1px 7px;background:#FFFDF7;',
    '  border-right:1px solid var(--line);box-shadow:inset 0 -2px 0 rgba(43,43,43,.10);',
    '  transition:background .06s linear,box-shadow .06s linear}',
    '.kb .wk:last-child{border-right:0}',
    '.kb .wk .sol{font:600 12px/1.15 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:var(--ink);letter-spacing:.02em;white-space:nowrap}',
    '.kb .wk .nm{font:9px/1.25 ui-monospace,SFMono-Regular,Menlo,monospace;color:#97896f;margin-top:3px;white-space:nowrap}',
    '.kb .kc{display:none;position:absolute;font:600 9px/1 ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;opacity:.55}',
    '.kb .wk .kc{bottom:39px;color:#8f8067}',
    '.kb .bk .kc{top:6px;color:#d6c7ab;font-size:8px}',
    '@media (hover:hover) and (pointer:fine){.kb .kc{display:block}}',
    '@media (max-width:639px){.kb .kc{display:none}}',
    '.kb .wk.on .kc,.kb .wk.play .kc,.kb .bk.on .kc,.kb .bk.play .kc{color:#fff3ec;opacity:.9}',
    '.kb .wk.on,.kb .wk.play{background:var(--stamp);box-shadow:inset 0 4px 9px rgba(0,0,0,.16)}',
    '.kb .wk.on .sol,.kb .wk.play .sol{color:#fff8ef}',
    '.kb .wk.on .nm,.kb .wk.play .nm{color:#f3d9cf}',
    '.kb .bk{position:absolute;top:0;height:62%;z-index:2;display:flex;flex-direction:column;',
    '  align-items:center;justify-content:flex-end;padding-bottom:6px;background:var(--ink);border:1px solid #191919;',
    '  border-top:0;border-radius:0 0 3px 3px;box-shadow:0 3px 4px -1px rgba(0,0,0,.45);',
    '  transition:background .06s linear}',
    '.kb .bk .sol{font:600 9.5px/1.1 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;',
    '  color:#fff8ef;margin-bottom:2px;white-space:nowrap;pointer-events:none}',
    '.kb .bk .nm{font:8px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#efe0c4;',
    '  white-space:nowrap;overflow:visible;letter-spacing:-.1px;pointer-events:none}',
    '.kb .bk.on,.kb .bk.play{background:var(--stamp);border-color:#8f3624;box-shadow:0 3px 4px -1px rgba(0,0,0,.35)}',
    '.kb .bk.on .sol,.kb .bk.play .sol{color:#fff8ef}',
    '.kb .bk.on .nm,.kb .bk.play .nm{color:#fff3ec}',
    '#kout{margin:4px 0 0;flex:none;padding:6px 12px 8px;border-top:1px solid var(--edge);background:var(--paper);',
    '  font:10px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8a8175;white-space:pre-wrap;word-break:break-all}',
    '@media (max-width:767px){',
    '  #keys{padding:4px calc(10px + var(--sar, 0px)) 6px calc(10px + var(--sal, 0px))}',
    '  #keys.folded{padding:2px calc(10px + var(--sar, 0px)) 3px calc(10px + var(--sal, 0px))}',
    '  #keys .kbt{font-size:11px}',
    '  #keys .kbr{display:none}',
    '  .kb{height:clamp(86px, 16dvh, 114px)}',
    '  .kb .wk{padding-bottom:6px}',
    '  .kb .wk .sol{font-size:10px}',
    '  .kb .wk .nm{font-size:8px;margin-top:2px}',
    '  .kb .bk{padding-bottom:5px}',
    '  .kb .bk .sol{font-size:8px}',
    '  .kb .bk .nm{font-size:7px;letter-spacing:-.25px}',
    '}',
    '@media (max-height:500px) and (max-width:960px){',
    '  .kb{height:76px}',
    '}'
  ].join('\n');

  var styleEl = document.getElementById('kb-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'kb-style';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = CSS;

  /* PC 键盘映射（白键 A–L/; 对应 C4–E5，黑键 W E T Y U O P 对应升音） */
  var KEY_MAP = {
    KeyZ: { midi: 55, cap: 'Z' }, KeyX: { midi: 57, cap: 'X' }, KeyC: { midi: 59, cap: 'C' },
    KeyA: { midi: 60, cap: 'A' }, KeyW: { midi: 61, cap: 'W' },
    KeyS: { midi: 62, cap: 'S' }, KeyE: { midi: 63, cap: 'E' },
    KeyD: { midi: 64, cap: 'D' },
    KeyF: { midi: 65, cap: 'F' }, KeyT: { midi: 66, cap: 'T' },
    KeyG: { midi: 67, cap: 'G' }, KeyY: { midi: 68, cap: 'Y' },
    KeyH: { midi: 69, cap: 'H' }, KeyU: { midi: 70, cap: 'U' },
    KeyJ: { midi: 71, cap: 'J' },
    KeyK: { midi: 72, cap: 'K' }, KeyO: { midi: 73, cap: 'O' },
    KeyL: { midi: 74, cap: 'L' }, KeyP: { midi: 75, cap: 'P' },
    Semicolon: { midi: 76, cap: ';' }
  };
  var CAP_BY_MIDI = {};
  Object.keys(KEY_MAP).forEach(function (code) {
    CAP_BY_MIDI[KEY_MAP[code].midi] = KEY_MAP[code].cap;
  });

  /* ---------------- 结构 ---------------- */
  var cap = document.createElement('div');
  cap.className = 'kbc';
  var hint = document.createElement('span');
  hint.className = 'kbt';
  hint.id = 'kb-voice';
  var octs = document.createElement('span');
  octs.className = 'kb-octs';
  var octButtons = [
    { label: 'C3', midi: 53 },
    { label: 'C4', midi: 65 },
    { label: 'C5', midi: 77 }
  ].map(function (item) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = item.label;
    b.dataset.midi = String(item.midi);
    b.addEventListener('click', function () { scrollToMidi(item.midi, true); });
    octs.appendChild(b);
    return b;
  });
  var range = document.createElement('span');
  range.className = 'kbr';
  range.textContent = 'C3–B5 · 键盘 Z X C / A–; / W–P';
  cap.appendChild(hint);
  cap.appendChild(octs);
  cap.appendChild(range);

  // #kb 本身就是键面容器（HTML 里已带 class="kb"），提示行放在它上面
  var board = kb;
  board.setAttribute('role', 'group');
  board.setAttribute('aria-label', '小钢琴，C3 到 B5');

  var whitePct = 100 / WHITE.length;     // 单个白键宽度（%）
  var blackW = whitePct * 0.62;          // 黑键宽约为白键 62%

  var keyEls = new Map();

  WHITE.forEach(function (midi) {
    var el = document.createElement('div');
    el.className = 'key wk';
    el.dataset.midi = String(midi);
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', pitchName(midi) + ' ' + solfege(midi, 0));
    if (CAP_BY_MIDI[midi]) {
      var kc = document.createElement('span');
      kc.className = 'kc';
      kc.textContent = CAP_BY_MIDI[midi];
      el.appendChild(kc);
    }
    var s = document.createElement('span');
    s.className = 'sol';
    s.textContent = solfege(midi, 0);
    var n = document.createElement('span');
    n.className = 'nm';
    n.textContent = pitchName(midi);
    el.appendChild(s);
    el.appendChild(n);
    board.appendChild(el);
    keyEls.set(midi, { el: el, sol: s });
  });

  BLACK.forEach(function (b) {
    var el = document.createElement('div');
    el.className = 'key bk';
    el.dataset.midi = String(b.midi);
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', pitchName(b.midi) + ' ' + solfege(b.midi, 0));
    el.style.left = ((b.after + 1) * whitePct - blackW / 2).toFixed(4) + '%';
    if (CAP_BY_MIDI[b.midi]) {
      var kc = document.createElement('span');
      kc.className = 'kc';
      kc.textContent = CAP_BY_MIDI[b.midi];
      el.appendChild(kc);
    }
    var sa = document.createElement('span');
    sa.className = 'sol';
    sa.textContent = solfege(b.midi, 0);
    el.appendChild(sa);
    el.style.width = blackW.toFixed(4) + '%';
    var n = document.createElement('span');
    n.className = 'nm';
    n.textContent = pitchName(b.midi);
    el.appendChild(n);
    board.appendChild(el);
    keyEls.set(b.midi, { el: el, sol: sa });
  });

  section.insertBefore(cap, kb);

  /* 键面宽度：每个白键不少于 KEY_W，宽屏铺满；窄屏横向滚动，默认滚到 C4 */
  var KEY_W = 34;
  function whiteW() { return board.clientWidth / WHITE.length; }
  function isScrollable() { return !board.hidden && board.scrollWidth > section.clientWidth + 4; }
  function updateOctHighlight() {
    if (!isScrollable()) return;
    var centerX = section.scrollLeft + section.clientWidth / 2;
    var idx = Math.max(0, Math.min(WHITE.length - 1, Math.floor(centerX / Math.max(1, whiteW()))));
    var centerMidi = WHITE[idx];
    var activeIdx = centerMidi < 60 ? 0 : (centerMidi < 72 ? 1 : 2);
    octButtons.forEach(function (b, i) { b.classList.toggle('on', i === activeIdx); });
  }
  function midiX(midi) {
    var item = keyEls.get(midi);
    if (item && item.el) return item.el.offsetLeft + item.el.offsetWidth / 2;
    var best = 0, bd = 99;
    WHITE.forEach(function (m, i) { var d = Math.abs(m - midi); if (d < bd) { bd = d; best = i; } });
    return (best + 0.5) * whiteW();
  }
  function scrollToMidi(midi, smooth) {
    if (!isScrollable()) return;
    var x = midiX(midi);
    var maxScroll = Math.max(0, section.scrollWidth - section.clientWidth);
    var target = Math.max(0, Math.min(maxScroll, x - section.clientWidth / 2));
    if (smooth && typeof section.scrollTo === 'function') {
      section.scrollTo({ left: target, behavior: 'smooth' });
    } else {
      section.scrollLeft = target;
    }
    updateOctHighlight();
  }
  function ensureVisible(el) {
    if (!el || !isScrollable()) return;
    var left = el.offsetLeft;
    var right = left + el.offsetWidth;
    var pad = Math.max(28, whiteW() * 1.2);
    var viewL = section.scrollLeft;
    var viewR = viewL + section.clientWidth;
    if (left < viewL + pad || right > viewR - pad) {
      var target = Math.max(0, Math.min(section.scrollWidth - section.clientWidth,
        (left + right) / 2 - section.clientWidth / 2));
      if (typeof section.scrollTo === 'function') section.scrollTo({ left: target, behavior: 'smooth' });
      else section.scrollLeft = target;
    }
  }
  /* 滚动停在整键边界上，避免左右两端出现半个键、让人误以为唱名标错了位置 */
  function snap() {
    var w = whiteW();
    if (!w || !isScrollable()) return;
    var target = Math.round(section.scrollLeft / w) * w;
    if (Math.abs(target - section.scrollLeft) > 0.5) section.scrollLeft = target;
    updateOctHighlight();
  }
  function layout(fresh) {
    var avail = Math.max(240, section.clientWidth - 24);
    board.style.width = Math.max(WHITE.length * KEY_W, avail) + 'px';
    section.classList.toggle('scrollable', isScrollable());
    if (fresh) {
      var idx = WHITE.indexOf(60);
      var target = idx * whiteW() - (section.clientWidth - KEY_W) / 2;
      section.scrollLeft = Math.max(0, target);
    }
    snap();
    updateOctHighlight();
  }
  layout(true);
  var snapT = 0;
  section.addEventListener('scroll', function () {
    updateOctHighlight();
    clearTimeout(snapT);
    snapT = setTimeout(snap, 140);
  }, { passive: true });
  window.addEventListener('resize', function () { layout(false); ensureVisible(playEl); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { layout(false); }, 200); });

  /* ---------------- 发声 / 音色提示 ---------------- */
  function playHold(midi) {
    var smf = window.SMF;
    if (!smf) return null;
    try {
      if (typeof smf.inputNote === 'function') smf.inputNote(midi, { source: 'keyboard' });
      if (typeof smf.hold === 'function') return smf.hold(midi);
      if (typeof smf.note === 'function') {
        var p = smf.note(midi, 1.2);
        if (p && typeof p.catch === 'function') p.catch(function () { });
      }
    } catch (e) { }
    return null;
  }
  function stopHandle(h) {
    if (h && typeof h.stop === 'function') {
      try { h.stop(); } catch (e) { }
    }
  }

  function voiceLabel() {
    var smf = window.SMF;
    var v = smf && typeof smf.voice === 'function' ? smf.voice() : '';
    if (v === 'piano') return '钢琴音';
    if (v === 'jennifer') return '唱名人声';
    if (v === 'both') return '钢琴 + 唱名';
    return '等待音源';
  }
  var playEl = null;
  var lastRangeKey = '';
  function syncFromPlayer() {
    hint.textContent = voiceLabel();
    var smf = window.SMF;
    if (!smf) return;
    if (typeof smf.doPc === 'function') {
      var dp = smf.doPc() || 0;
      if (dp !== curDoPc) {
        curDoPc = dp;
        keyEls.forEach(function (item, midi) {
          var s = solfege(midi, curDoPc);
          item.sol.textContent = s;
          item.el.setAttribute('aria-label', pitchName(midi) + ' ' + s);
        });
      }
    }
    if (typeof smf.pieceRange === 'function') {
      var rg = smf.pieceRange();
      var rk = rg ? (rg.no + ':' + rg.min + ':' + rg.max) : '';
      if (rk && rk !== lastRangeKey) {
        lastRangeKey = rk;
        if (rg.min && rg.max && isScrollable()) scrollToMidi(Math.round((rg.min + rg.max) / 2), false);
      }
    }
    if (typeof smf.activeMidi === 'function') {
      var m = smf.activeMidi();
      var nextEl = (typeof m === 'number' && keyEls.has(m)) ? keyEls.get(m).el : null;
      if (nextEl !== playEl) {
        if (playEl) playEl.classList.remove('play');
        playEl = nextEl;
        if (playEl) {
          playEl.classList.add('play');
          ensureVisible(playEl);
        }
      }
    }
  }
  function refreshHint() { syncFromPlayer(); }
  syncFromPlayer();
  if (window.SMF && typeof window.SMF.subscribe === 'function') {
    window.SMF.subscribe(syncFromPlayer);
  } else {
    setInterval(syncFromPlayer, 400);
  }

  /* ---------------- 指针交互：多指 + 滑奏 + 按住延音 ---------------- */
  var down = new Map();   // pointerId -> { el, midi, handle }
  var held = new Map();   // element -> 按下的手指数

  function paint(el) {
    var n = (held.get(el) || 0) + 1;
    held.set(el, n);
    if (n === 1) el.classList.add('on');
  }
  function unpaint(el) {
    var n = (held.get(el) || 0) - 1;
    if (n <= 0) { held.delete(el); el.classList.remove('on'); }
    else held.set(el, n);
  }
  const collapse = document.createElement('button');
  collapse.type = 'button';
  cap.appendChild(collapse);
  collapse.setAttribute('aria-controls', 'kb');
  function syncPianoBtn() {
    var mb = document.getElementById('mPianoBtn');
    if (mb) mb.setAttribute('aria-pressed', String(!board.hidden));
  }
  function fold(value) {
    board.hidden = value;
    section.classList.toggle('folded', value);
    collapse.textContent = value ? '展开小钢琴' : '收起';
    collapse.setAttribute('aria-expanded', String(!value));
    syncPianoBtn();
    if (!value) {
      layout(false);
      requestAnimationFrame(function () {
        if (playEl && !board.hidden) scrollToMidi(+playEl.dataset.midi, false);
      });
    }
    else section.classList.remove('scrollable');
    requestAnimationFrame(function () { if (window.SMF && window.SMF.relayout) window.SMF.relayout(); });
  }
  var userFoldPref = null;
  try {
    var savedFold = localStorage.getItem('smf2.fold');
    if (savedFold === '0' || savedFold === '1') userFoldPref = savedFold === '1';
  } catch {}
  var folded = userFoldPref !== null ? userFoldPref : document.body.classList.contains('ui-mobile');
  var tempOpened = false;
  fold(folded);
  function toggleFold() {
    tempOpened = false;
    fold(!board.hidden);
    userFoldPref = board.hidden;
    try { localStorage.setItem('smf2.fold', board.hidden ? '1' : '0'); } catch {}
  }
  collapse.onclick = toggleFold;
  window.SMF_KB = {
    toggle: toggleFold,
    syncMobile(isMobile) {
      if (!tempOpened && userFoldPref === null) fold(isMobile);
      else syncPianoBtn();
    },
    setTempOpen(open) {
      if (open && board.hidden) {
        tempOpened = true;
        fold(false);
      } else if (!open && tempOpened) {
        tempOpened = false;
        fold(true);
      }
    }
  };
  keyEls.get(60).el.tabIndex=0;
  const pressed = new Map(); // code -> { el, handle }
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || document.querySelector('[aria-modal=true].open')) return;
    const key = e.target.closest?.('#kb .key');
    if (key && ['ArrowLeft','ArrowRight','Home','End'].includes(e.code)) {
      e.preventDefault();
      const n = e.code==='Home' ? 48 : e.code==='End' ? 83 :
        Math.min(83,Math.max(48,+key.dataset.midi+(e.code==='ArrowLeft'?-1:1)));
      key.tabIndex=-1;
      const next=keyEls.get(n).el;
      next.tabIndex=0;
      next.focus();
      ensureVisible(next);
      return;
    }
    const info = key && ['Space','Enter'].includes(e.code) ? {midi:+key.dataset.midi} : KEY_MAP[e.code];
    if (!info || e.repeat || pressed.has(e.code) || e.ctrlKey || e.altKey || e.metaKey ||
        e.target.isContentEditable || e.target.closest?.('input,textarea,select')) return;
    const item = keyEls.get(info.midi);
    if (!item) return;
    e.preventDefault();
    paint(item.el);
    const handle = playHold(info.midi);
    pressed.set(e.code, { el: item.el, handle: handle });
  });
  window.addEventListener('keyup', e => {
    const rec = pressed.get(e.code);
    if (rec) {
      unpaint(rec.el);
      stopHandle(rec.handle);
      pressed.delete(e.code);
    }
  });
  window.addEventListener('blur', () => {
    pressed.forEach(rec => { unpaint(rec.el); stopHandle(rec.handle); });
    pressed.clear();
  });
  function keyAt(x, y) {
    var el = document.elementFromPoint(x, y);
    while (el && el !== board) {
      if (el.classList && el.classList.contains('key')) return el;
      el = el.parentNode;
    }
    return null;
  }
  function enter(pid, el) {
    var cur = down.get(pid);
    if (!cur) return;
    var midi = el ? +el.dataset.midi : null;
    if (cur.midi === midi) return;               // 同一个键不重复触发
    if (cur.el) unpaint(cur.el);
    stopHandle(cur.handle);
    if (!el) { down.set(pid, { el: null, midi: null, handle: null }); return; }
    paint(el);
    var handle = playHold(midi);
    down.set(pid, { el: el, midi: midi, handle: handle });
  }

  /* 事件同时挂在 board / document / window 三处：手指移出键盘、或浏览器把指针捕获
   * 改派到 board 时都能收到；处理器都是幂等的，一个事件被多次调用不会重复发声。 */
  var targets = [board, document, window];
  function listen(type, fn, opts) {
    for (var i = 0; i < targets.length; i++) {
      try { targets[i].addEventListener(type, fn, opts); }
      catch (err) { targets[i].addEventListener(type, fn); }
    }
  }

  board.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var el = keyAt(e.clientX, e.clientY);
    if (!el) return;                              // 指针不在键上：不拦截，交还给页面滚动
    e.preventDefault();                           // 只有落在键上才拦默认行为
    try { if (board.setPointerCapture) board.setPointerCapture(e.pointerId); } catch (err) { }
    var midi = +el.dataset.midi;
    var old = down.get(e.pointerId);
    if (old) {
      if (old.el) unpaint(old.el);
      stopHandle(old.handle);
    }
    paint(el);
    var handle = playHold(midi);
    down.set(e.pointerId, { el: el, midi: midi, handle: handle });
    refreshHint();
  });

  listen('pointermove', function (e) {
    if (!down.has(e.pointerId)) return;
    if (e.cancelable) e.preventDefault();
    enter(e.pointerId, keyAt(e.clientX, e.clientY));
  }, { passive: false });

  function release(e) {
    var cur = down.get(e.pointerId);
    if (!cur) return;
    if (cur.el) unpaint(cur.el);
    stopHandle(cur.handle);
    down.delete(e.pointerId);
    try { if (board.releasePointerCapture) board.releasePointerCapture(e.pointerId); } catch (err) { }
  }
  listen('pointerup', release, false);
  listen('pointercancel', release, false);
  window.addEventListener('blur', function () {
    down.forEach(function (c) { if (c.el) unpaint(c.el); stopHandle(c.handle); });
    down.clear();
  });

  /* ---------------- ?ktest=1 自检 ---------------- */
  if (/[?&]ktest=1(?:&|$)/.test(location.search)) ktest();

  function ktest() {
    var out = document.getElementById('kout');
    if (!out) {
      out = document.createElement('pre');
      out.id = 'kout';
      document.body.appendChild(out);
    }
    var lines = [];
    function flush() { out.textContent = lines.join('\n'); }

    lines.push('keys=' + WHITE.length + ' white / ' + BLACK.length + ' black');
    flush();

    function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function kits() {
      try {
        var smf = window.SMF;
        return smf && typeof smf.kits === 'function' ? smf.kits() : {};
      } catch (e) { return {}; }
    }
    function btn(m) {
      var list = document.querySelectorAll('#seg button');
      for (var i = 0; i < list.length; i++) if (list[i].dataset.m === m) return list[i];
      return null;
    }

    /** 调 SMF.note；无手势的浏览器会让音频上下文停在 suspended，
     *  这里最多等 900ms 就记 pending，不把自检卡死。 */
    function safeNote(midi) {
      return new Promise(function (resolve) {
        var done = false;
        var timer = setTimeout(function () {
          if (!done) { done = true; resolve('pending'); }
        }, 900);
        function finish(v) { if (!done) { done = true; clearTimeout(timer); resolve(v); } }
        try {
          var smf = window.SMF;
          if (!smf || typeof smf.note !== 'function') return finish('no-smf');
          var p = smf.note(midi, 1.2);
          if (p && typeof p.then === 'function') {
            p.then(function (v) { finish(v ? 'ok' : 'empty'); },
              function (err) { finish('err:' + err); });
          } else finish('sent');
        } catch (err) { finish('throw:' + err); }
      });
    }

    /** --virtual-time-budget 下 setTimeout 会瞬间耗尽虚拟时钟，
     *  用 MessageChannel 占住任务队列，让 fetch / decodeAudioData 的回调真正跑完。 */
    function spinUntil(fn, maxHops) {
      return new Promise(function (res) {
        var ch = new MessageChannel(), hops = 0, stop = false;
        ch.port1.onmessage = function () {
          if (stop) return;
          if (fn() || ++hops > maxHops) {
            stop = true;
            ch.port1.close();
            return res(hops);
          }
          ch.port2.postMessage(0);
        };
        ch.port2.postMessage(0);
      });
    }

    /** 无头环境没有用户手势，SMF.note 会停在 ctx.resume()；
     *  这里借用页面播放按钮走 loadKit 的真实预载路径（只 fetch + decode，
     *  不依赖上下文恢复），预载完立刻暂停并把音色切回钢琴。 */
    async function prime(voice, maxHops) {
      var b = btn(voice);
      if (b) b.click();
      await wait(60);
      var pb = document.getElementById('play');
      if (!pb) return false;
      pb.click();
      await spinUntil(function () {
        var k = kits();
        return (voice === 'piano' ? k.piano : k.jennifer) > 0;
      }, maxHops);
      var k = kits();
      var ok = (voice === 'piano' ? k.piano : k.jennifer) > 0;
      if (pb.textContent === '\u2016') pb.click();   // 停住，别把谱面留在播放态
      return ok;
    }

    setTimeout(function () {
      var seq = [60, 64, 67, 72];
      var names = { 60: 'C4', 64: 'E4', 67: 'G4', 72: 'C5' };
      var result = [];
      (async function () {
        var smf = window.SMF;
        if (!smf) {
          lines.push('SMF 未就绪，只写了键数');
          flush();
          return;
        }
        // 1.2s 后先按 C4 E4 G4 C5 依次弹
        for (var i = 0; i < seq.length; i++) {
          result.push(names[seq[i]] + ':' + await safeNote(seq[i]));
          await wait(120);
        }
        // 再用播放按钮走一遍样本预载，证明 kits 里是真解码过的样本
        var primePiano = await prime('piano', 300000);
        var primeVoice = await prime('jennifer', 120000);
        var back = btn('piano');
        if (back) back.click();
        lines.push('voice=' + (smf.voice ? smf.voice() : 'n/a'));
        lines.push('kits=' + JSON.stringify(kits()));
        lines.push('notes=' + result.join(' '));
        lines.push('preload=piano:' + primePiano + ' jennifer:' + primeVoice +
          '（借播放按钮预载样本，预载后已暂停）');
        flush();
      })().catch(function (e) {
        lines.push('ktest 异常：' + (e && e.message ? e.message : e));
        flush();
      });
    }, 1200);
  }
})();
