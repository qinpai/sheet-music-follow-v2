'use strict';
// Production: private loopback API behind the site's TLS reverse proxy.
// --preview: loopback-only demo with a disposable in-memory database.
const { createServer } = require('node:http');
const { isIP } = require('node:net');
const { randomBytes, createHmac } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const Sight = require('../scoring.js');
const notes = require('../data/notes.json');
const pieces = new Map(require('../data/pieces.json').pieces.map(p => [p.no, p]));
const root = path.resolve(__dirname, '..');
const minute = 60000, day = 1440 * minute, lifetime = 30 * day, ticketLifetime = 15 * minute;
const random = () => randomBytes(32).toString('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const invalid = () => fail(400, '提交内容无效，请检查后重试。');
const strict = (body, keys) => {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).length !== keys.length || !keys.every(k => Object.hasOwn(body, k))) invalid();
};
function cleanName(value) {
  const name = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  if (!/^[\p{Script=Han}a-zA-Z0-9_]{2,12}$/u.test(name))
    fail(400, '昵称请用 2–12 个汉字、字母、数字或下划线。');
  return name;
}

function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=2000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sight36_tickets(
      token TEXT PRIMARY KEY, owner TEXT UNIQUE, piece TEXT, started INTEGER);
    CREATE INDEX IF NOT EXISTS sight36_expiry ON sight36_tickets(started);
    CREATE TABLE IF NOT EXISTS sight36_best(
      piece TEXT, owner TEXT, name TEXT COLLATE NOCASE NOT NULL,
      score INTEGER CHECK(score BETWEEN 0 AND 100), saved INTEGER,
      PRIMARY KEY(piece, owner), UNIQUE(piece, name));
    CREATE INDEX IF NOT EXISTS sight36_top ON sight36_best(piece, score DESC, saved);
    CREATE INDEX IF NOT EXISTS sight36_retention ON sight36_best(saved);
  `);
  return db;
}

function makeServer({ preview = false, file = ':memory:', origin, secret = random(), clock = Date.now, proxy = false } = {}) {
  const db = openStore(file);
  const hash = s => createHmac('sha256', secret).update(s).digest('hex');
  const buckets = new Map();
  function limit(key, cap, window, now) {
    let b = buckets.get(key);
    if (!b || now >= b.until) {
      if (buckets.size >= 20000) fail(429, '请稍后再试。');
      b = { n: 0, until: now + window };
      buckets.set(key, b);
    }
    if (++b.n > cap) throw Object.assign(new Error('请求过多，请稍后再试。'),
      { status: 429, retry: Math.ceil((b.until - now) / 1000) });
  }
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  // Keep legacy V3.4 (best/tickets) and V3.5 (sight_best/sight_tickets) isolated
  // from sight-36, while still honoring withdrawal and 30-day retention cleanup.
  const hasTable = table => !!get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table);
  const old34Scores = hasTable('best'), old34Tickets = hasTable('tickets');
  const old35Scores = hasTable('sight_best'), old35Tickets = hasTable('sight_tickets');

  function prune(now) {
    if (old34Scores) run('DELETE FROM best WHERE saved<=?', now - lifetime);
    if (old34Tickets) run('DELETE FROM tickets WHERE started<=?', now - ticketLifetime);
    if (old35Scores) run('DELETE FROM sight_best WHERE saved<=?', now - lifetime);
    if (old35Tickets) run('DELETE FROM sight_tickets WHERE started<=?', now - ticketLifetime);
    for (const [key, b] of buckets) if (now >= b.until) buckets.delete(key);
    run('DELETE FROM sight36_tickets WHERE started<=?', now - ticketLifetime);
    run('DELETE FROM sight36_best WHERE saved<=?', now - lifetime);
  }
  prune(clock());
  const timer = setInterval(() => {
    try { prune(clock()); }
    catch (err) { console.error('Ranking maintenance:', err.code || 'internal'); }
  }, minute);
  timer.unref();

  function mine(piece, owner, now) {
    const row = get('SELECT score FROM sight36_best WHERE piece=? AND owner=? AND saved>?', piece, owner, now - lifetime);
    if (!row) return null;
    return {
      ...row,
      rank: get('SELECT COUNT(*)+1 AS n FROM sight36_best WHERE piece=? AND score>? AND saved>?',
        piece, row.score, now - lifetime).n
    };
  }

  function board(piece, owner, now) {
    if (!pieces.has(piece)) invalid();
    const rows = db.prepare(`SELECT name,score,owner=? AS mine FROM sight36_best
      WHERE piece=? AND saved>? ORDER BY score DESC, saved, name LIMIT 20`).all(owner, piece, now - lifetime);
    let rank = 0;
    rows.forEach((row, i) => {
      if (!i || row.score !== rows[i - 1].score) rank = i + 1;
      row.rank = rank;
      row.mine = !!row.mine;
    });
    return {
      scheme: Sight.version,
      rows,
      mine: mine(piece, owner, now),
      count: get('SELECT COUNT(*) AS n FROM sight36_best WHERE piece=? AND saved>?', piece, now - lifetime).n
    };
  }

  function write(route, body, owner, ip, now) {
    const fields = route === 'submit'
      ? ['piece', 'ticket', 'consent', 'name', 'cents', 'timing', 'extra', 'scheme']
      : route === 'start' ? ['piece', 'scheme'] : ['piece'];
    strict(body, fields);
    const { piece } = body, p = pieces.get(piece);
    if (!p) invalid();
    if (route !== 'remove' && body.scheme !== Sight.version) fail(400, '页面版本已过期，请刷新后再试。');
    if (route === 'start') {
      limit('starts:' + owner, 8, minute, now);
      limit('startIP:' + ip, 80, minute, now);
      if (get('SELECT COUNT(*) AS n FROM sight36_tickets').n >= 5000) fail(429, '当前参与人数较多。');
      const ticket = random();
      run('INSERT OR REPLACE INTO sight36_tickets VALUES (?,?,?,?)', hash(ticket), owner, piece, now);
      return { scheme: Sight.version, ticket, ttlMs: ticketLifetime };
    }
    if (route === 'remove') {
      if (old34Scores) run('DELETE FROM best WHERE piece=? AND owner=?', piece, owner);
      if (old35Scores) run('DELETE FROM sight_best WHERE piece=? AND owner=?', piece, owner);
      if (old35Tickets) run('DELETE FROM sight_tickets WHERE owner=? AND piece=?', owner, piece);
      run('DELETE FROM sight36_best WHERE piece=? AND owner=?', piece, owner);
      run('DELETE FROM sight36_tickets WHERE owner=? AND piece=?', owner, piece);
      return { removed: true };
    }
    limit('posts:' + owner, 4, minute, now);
    limit('ipPosts:' + ip, 40, minute, now);
    const { ticket, consent, cents, extra } = body;
    if (consent !== true) fail(400, '需主动同意才能公开成绩。');
    const name = cleanName(body.name);
    if (typeof ticket !== 'string' || !/^[0-9a-f]{64}$/.test(ticket) ||
        !Number.isInteger(extra) || extra < 0 || extra > 200 ||
        !Array.isArray(cents) || cents.length !== p.noteCount ||
        cents.some(c => c !== null && (!Number.isInteger(c) || Math.abs(c) > 9600))) invalid();

    const token = hash(ticket);
    const t = get('SELECT started FROM sight36_tickets WHERE token=? AND owner=? AND piece=?', token, owner, piece);
    if (!t || now - t.started >= ticketLifetime) fail(409, '本次模考凭证已失效或已提交，请重新模考。');
    const scope = notes[p.id];
    if (!Sight.validTiming(body.timing, cents, scope)) invalid();
    const grade = Sight.grade(cents, body.timing, scope, { mode: 'relative', extraAttacks: extra, strictTempo: true });
    if (grade.confirmed * 5 < p.noteCount * 4)
      fail(400, '确认完成的音符（音高与独立起音）需覆盖至少 80%。');
    if (now - t.started < p.beats * minute / p.bpm * 0.90 - 250) fail(409, '请完整唱完本曲。');
    run('DELETE FROM sight36_best WHERE piece=? AND saved<=?', piece, now - lifetime);
    if (get('SELECT 1 FROM sight36_best WHERE piece=? AND name=? AND owner<>?', piece, name, owner))
      fail(409, '本曲已有同名昵称，请更换。');
    const old = mine(piece, owner, now);
    if (!old && get('SELECT COUNT(*) AS n FROM sight36_best WHERE piece=?', piece).n >= 2000)
      fail(429, '本曲当前名额已满。');
    limit('daily:' + owner, 20, day, now);
    limit('dailyIP:' + ip, 300, day, now);
    limit('dailyName:' + hash(piece + name.toLowerCase()), 12, day, now);
    run('DELETE FROM sight36_tickets WHERE token=?', token);
    const updated = !old || grade.score > old.score;
    if (updated) {
      run('INSERT INTO sight36_best VALUES (?,?,?,?,?) ON CONFLICT(piece,owner) DO UPDATE SET name=excluded.name, score=excluded.score, saved=excluded.saved',
        piece, owner, name, grade.score, now);
    }
    return { updated, ...mine(piece, owner, now) };
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    function send(status, result) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    }
    try {
      const url = new URL(req.url, 'http://localhost');
      if (['GET', 'HEAD'].includes(req.method) && !url.pathname.startsWith('/api/rank/'))
        return serveSite(url.pathname, res, req.method === 'HEAD');
      const match = /^\/api\/rank\/(board|start|submit|remove)$/.exec(url.pathname);
      if (!match) fail(404, '未找到接口。');
      const route = match[1], now = clock();
      const address = proxy ? req.headers['x-real-ip'] : req.socket.remoteAddress;
      if (!isIP(address)) fail(400, '请检查反向代理地址配置。');
      const ip = hash('net:' + address);
      limit('all:' + ip, 180, minute, now);
      const expected = preview ? 'http://127.0.0.1:' + server.address().port : origin;
      const cookie = preview ? 'smf_preview' : '__Host-smf_rank';
      const value = (req.headers.cookie || '').split(/;\s*/).find(s => s.startsWith(cookie + '='))?.slice(cookie.length + 1);
      let id = value?.slice(0, 64);
      if (!id || !/^[0-9a-f]{64}$/.test(id) || value !== id + '.' + hash('sign:' + id)) id = null;
      if (route === 'board' && req.method === 'GET')
        return send(200, board(url.searchParams.get('piece'), id ? hash('user:' + id) : '', now));
      if (route === 'board' || req.method !== 'POST') fail(405, '请求方法不支持。');
      if (req.headers.origin !== expected || req.headers['x-practice'] !== '1') fail(403, '请从本站发起请求。');
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '需要 JSON。');
      if (!id && route !== 'start') fail(403, '当前浏览器缺少凭证，请允许本站 Cookie。');
      const length = Number(req.headers['content-length']);
      if (!Number.isInteger(length) || length < 1 || length > 4096) fail(413, '请求大小超限。');
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) fail(413, '请求大小超限。');
      }
      let data;
      try { data = JSON.parse(raw); } catch { invalid(); }
      if (!id) id = random();
      let result;
      db.exec('BEGIN IMMEDIATE');
      try {
        result = write(route, data, hash('user:' + id), ip, clock());
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      if (route === 'start') {
        res.setHeader('Set-Cookie',
          cookie + '=' + id + '.' + hash('sign:' + id) + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=2678400' + (preview ? '' : '; Secure'));
      }
      send(200, result);
    } catch (error) {
      if (!error.status) console.error('Ranking error:', error.code || 'internal');
      if (error.status === 429) res.setHeader('Retry-After', String(error.retry || 60));
      if (error.status === 413) res.setHeader('Connection', 'close');
      send(error.status || 500, { error: error.status ? error.message : '服务暂不可用。' });
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 8000;
  server.maxConnections = 120;
  server.on('close', () => { clearInterval(timer); db.close(); });
  return server;
}

function serveSite(uri, res, head) {
  const name = uri === '/' ? 'index.html' : uri.slice(1);
  if (!/^(LICENSE|THIRD-PARTY-NOTICES\.md|index\.html|(?:player|pitch|intonation|scoring|keyboard|audio|sw|ranking|quiz)\.js|bravura-subset\.otf|data\/(pieces|notes|keys)\.json|samples\/(piano|jennifer)\.json)$/.test(name)) {
    res.writeHead(404); res.end(); return;
  }
  const stat = fs.statSync(path.join(root, name));
  res.setHeader('Content-Length', stat.size);
  res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.otf': 'font/otf', '.json': 'application/json' })[path.extname(name)] || 'text/plain; charset=utf-8');
  if (head) return res.end();
  fs.createReadStream(path.join(root, name)).on('error', () => res.destroy()).pipe(res);
}

module.exports = { makeServer };
if (require.main === module) {
  const preview = process.argv.includes('--preview');
  const { SMF_ORIGIN: origin, SMF_DB: file } = process.env;
  let secret = process.env.SMF_SECRET;
  if (!preview) {
    if (!origin || !origin.startsWith('https://') || new URL(origin).origin !== origin ||
        !file || !path.isAbsolute(file) || !path.relative(root, file).startsWith('..' + path.sep)) {
      throw Error('Set SMF_ORIGIN and an absolute SMF_DB outside the web root. See DEPLOY.md.');
    }
    process.umask(0o077);
    if (!secret) {
      const keyFile = file + '.key';
      if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, random(), { flag: 'wx', mode: 0o600 });
      secret = fs.readFileSync(keyFile, 'utf8').trim();
    }
    if (secret.length < 32) throw Error('Invalid signing key');
  }
  const api = makeServer(preview ? { preview } : { origin, file, secret, proxy: true });
  const host = !preview && process.env.SMF_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1';
  api.listen(Number(process.env.PORT || 8787), host, () => console.log('Listening on ' + host + ':' + api.address().port));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => api.close());
}
