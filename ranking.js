// Accompanied practice and non-1x mock exams never contact the ranking service.
// Full-speed (1x) independent mock exams silently request an anonymous timing
// ticket so the student can choose whether to submit after seeing the report.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('rankDialog'), form = $('rankForm');
  let piece, attempt, busy = false, returnToReport = false, view = 0;
  let reportPiece = null, expiryTimer, expiresAt = 0;

  async function api(path, data) {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 9000);
    try {
      const response = await fetch('api/rank/' + path, {
        method: data ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', signal: ctrl.signal,
        headers: data ? { 'Content-Type': 'application/json', 'X-Practice': '1' } : {},
        body: data ? JSON.stringify(data) : undefined
      });
      if (response.status === 429) {
        const wait = Number(response.headers.get('Retry-After'));
        throw new Error(wait > 0 ? '请求过多，请在 ' + wait + ' 秒后重试。' : '操作过于频繁，请稍后再试。');
      }
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error();
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '请求未完成');
      return result;
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError || err.name === 'AbortError' || !err.message) {
        throw new Error('当前站点未连接排行榜服务，本地练习和评分仍可使用。');
      }
      throw err;
    } finally { clearTimeout(timeout); }
  }

  // Silently obtain an anonymous timing ticket at the start of a 1x mock exam.
  // Never blocks or errors out local mock exams when offline or without backend.
  async function requestTicket(pieceNo) {
    try {
      const start = Date.now();
      const result = await api('start', { piece: pieceNo, scheme: SightReading.version });
      if (result.scheme !== SightReading.version || !result.ticket) return null;
      return { ticket: result.ticket, expiresAt: start + (result.ttlMs ?? 900000) };
    } catch {
      return null;
    }
  }

  function discard() {
    reportPiece = null;
    clearForm();
  }
  function clearForm() {
    clearTimeout(expiryTimer);
    attempt = null;
    form.hidden = true;
    form.reset();
  }
  function finish(message, detail = '') {
    clearForm();
    $('rankEligibility').textContent = message;
    $('rankResult').textContent = detail;
    validate();
  }
  function checkExpiry() {
    if (attempt && !busy && Date.now() >= expiresAt) finish('本次模考提交凭证已过期，请重新模考。');
  }

  function report(ticketInfo, info, cents, grade, timing, meta = {}) {
    clearForm();
    reportPiece = info.no;
    $('rankResult').textContent = '';
    const {
      extraAttacks = 0, isMock = false, rate = 1,
      captureOk = true, captureReason = '', full = true
    } = meta;
    const ticket = typeof ticketInfo === 'string' ? ticketInfo : ticketInfo?.ticket || null;
    if (ticketInfo && typeof ticketInfo === 'object' && ticketInfo.expiresAt) {
      expiresAt = ticketInfo.expiresAt;
    }
    const confirmed = grade?.confirmed ?? grade?.hits ?? 0;
    const enough = !!timing && confirmed * 5 >= info.noteCount * 4 && cents.length === info.noteCount;
    const isFullSpeedMock = isMock && full && Math.abs(rate - 1) <= .005;

    if (!captureOk) {
      $('rankEligibility').textContent = captureReason || '收音异常，本次不可提交上榜，请重测。';
    } else if (!isMock) {
      $('rankEligibility').textContent = '仅保留本地练习分。完成原速模考后可在报告中提交上榜。';
    } else if (!isFullSpeedMock) {
      $('rankEligibility').textContent = '变速模考仅保留本地报告；选择原速模考可提交上榜。';
    } else if (!enough) {
      $('rankEligibility').textContent = '确认完成的音符不足 80%，本轮仅保留本地评分。';
    } else if (!ticket) {
      $('rankEligibility').textContent = '当前未连接排行榜服务，已保留本次本地模考成绩。';
    } else {
      attempt = {
        ticket, piece: info.no, cents, timing,
        extra: Math.max(0, Math.min(200, extraAttacks | 0)),
        scheme: SightReading.version
      };
      form.hidden = false;
      expiryTimer = setTimeout(checkExpiry, Math.max(0, expiresAt - Date.now()));
      $('rankEligibility').textContent = '原速模考达标 · 可自愿提交上榜，点击提交前不会发送成绩。';
    }
    validate();
  }

  function validate() {
    const nickname = $('rankName').value.trim().normalize('NFKC');
    const valid = /^[\p{Script=Han}a-zA-Z0-9_]{2,12}$/u.test(nickname);
    $('rankName').setAttribute('aria-invalid', String(!!nickname && !valid));
    $('rankSend').disabled = busy || !attempt || !$('rankConsent').checked || !valid;
    $('rankName').disabled = $('rankConsent').disabled = busy;
  }

  form.addEventListener('input', validate);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    checkExpiry();
    validate();
    if ($('rankSend').disabled) return;
    const current = attempt;
    const name = $('rankName').value.trim();
    busy = true;
    validate();
    $('rankResult').textContent = '提交中…';
    try {
      const result = await api('submit', { ...current, name, consent: true });
      if (current !== attempt) return;
      finish('成绩已处理', (result.updated ? '已上榜' : '已保留更高或相同成绩') +
        ' · 最高 ' + result.score + ' 分 · 第 ' + result.rank + ' 名');
    } catch (err) {
      if (current === attempt) $('rankResult').textContent = err.message;
    } finally { busy = false; checkExpiry(); validate(); }
  });

  async function refresh() {
    const seq = ++view;
    $('rankStatus').textContent = '正在读取…';
    $('rankList').replaceChildren();
    $('rankRemove').hidden = true;
    try {
      const result = await api('board?piece=' + encodeURIComponent(piece.no));
      if (seq !== view) return;
      if (result.scheme !== SightReading.version) throw Error('服务器尚未更新排行榜版本，请刷新页面或联系维护者。');
      $('rankStatus').textContent = result.mine ? '我的最高分 ' + result.mine.score + ' · 第 ' + result.mine.rank + ' 名' :
        result.rows.length ? '共 ' + result.count + ' 条成绩' : '还没有成绩，完成原速模考即可提交。';
      $('rankRemove').hidden = !result.mine;
      for (const row of result.rows) {
        const li = document.createElement('li');
        if (row.mine) li.className = 'mine';
        const label = document.createElement('span'), score = document.createElement('strong');
        label.textContent = row.name + (row.mine ? '（我）' : '');
        score.textContent = row.score + ' 分';
        li.append(String(row.rank).padStart(2, '0') + '　', label, score);
        $('rankList').appendChild(li);
      }
    } catch (err) { if (seq === view) $('rankStatus').textContent = err.message; }
  }

  function open() {
    if (!$('moreMenu').hidden) $('moreClose').click();
    returnToReport = $('prDialog').classList.contains('open');
    if (returnToReport) {
      $('prDialog').classList.remove('open');
      $('prMask').classList.remove('open');
    }
    window.SMF.pause();
    window.PitchMeter.stop(!window.PitchMeter.isActive() && !$('pitchBar').hidden);
    piece = window.SMF.pieceInfo();
    $('rankTitle').textContent = '视唱排行榜 · ' + piece.title;
    panel.hidden = $('rankMask').hidden = false;
    panel.classList.add('open');
    panel.scrollTop = 0;
    window.practiceDialog(panel, true);
    refresh();
  }

  function close() {
    view++;
    panel.hidden = $('rankMask').hidden = true;
    panel.classList.remove('open');
    if (returnToReport) {
      reopen();
      $('prDialog').classList.add('open');
      $('prMask').classList.add('open');
      returnToReport = false;
    }
    window.practiceDialog(panel, false);
  }

  $('rankRemove').onclick = async () => {
    if (!confirm('撤回本浏览器在这首曲目的公开成绩？本曲待提交的成绩也会取消。')) return;
    const seq = ++view;
    $('rankRemove').disabled = true;
    try {
      const no = piece.no;
      await api('remove', { piece: no });
      if (reportPiece === no) finish('已撤回本曲公开成绩');
      if (seq === view) await refresh();
    } catch (err) {
      if (seq === view) $('rankStatus').textContent = err.message;
    } finally { $('rankRemove').disabled = false; }
  };

  for (const id of ['rankOpen', 'mRankBtn', 'prRank']) {
    const el = $(id);
    if (el) el.onclick = open;
  }
  $('rankMask').onclick = $('rankClose').onclick = close;
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });

  function reopen() {
    checkExpiry();
    $('rankConsent').checked = false;
    validate();
  }

  window.RankBoard = { report, reopen, discard, requestTicket, open };
})();
