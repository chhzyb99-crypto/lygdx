const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const db = require('./db');
const sms = require('./sms');
const { seed } = require('./seed');

const PORT = process.env.PORT || 3000;
const WEB_DIR = path.join(__dirname, '..', 'web');
const SCORE = { single: 1, multi: 2, judge: 1 };
const SESSION_TTL = 12 * 3600 * 1000;
const SMS_TTL = 5 * 60 * 1000;
const SMS_RESEND_GAP = 60 * 1000;
const SUBMIT_GRACE = 30 * 1000;

seed();

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
if (!db.prepare('SELECT value FROM meta WHERE key=?').get('admin_pass_sha')) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?,?)').run('admin_pass_sha', sha256('admin888'));
}
function setMeta(k, v) { db.prepare('INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v); }
function getMeta(k) { const r = db.prepare('SELECT value FROM meta WHERE key=?').get(k); return r ? r.value : null; }

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function token() { return crypto.randomBytes(24).toString('hex'); }
function now() { return Date.now(); }

const playerSessions = new Map(); // token -> {uid, expires}
const adminSessions = new Map();  // token -> {expires}

function parseCookies(req) {
  const out = {}; const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function currentPlayer(req) {
  const t = parseCookies(req).sid; if (!t) return null;
  const s = playerSessions.get(t); if (!s || s.expires < now()) { playerSessions.delete(t); return null; }
  s.expires = now() + SESSION_TTL; return s;
}
function currentAdmin(req) {
  const t = parseCookies(req).adminSid; if (!t) return false;
  const s = adminSessions.get(t); if (!s || s.expires < now()) { adminSessions.delete(t); return false; }
  s.expires = now() + SESSION_TTL; return true;
}
function setCookie(res, name, val) {
  res.setHeader('Set-Cookie', `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`);
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 10 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { resolve(null); }
    });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/admin') rel = '/admin.html';
  const file = path.normalize(path.join(WEB_DIR, rel));
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      fs.readFile(path.join(WEB_DIR, 'index.html'), (e2, d2) => {
        if (e2) { res.writeHead(404); return res.end('Not Found'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(d2);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// 从候选池按难度比例（基础35% / 进阶45% / 挑战20%）抽取 k 题
function pickFromPool(rows, k) {
  const easy = Math.round(k * 0.35), hard = Math.round(k * 0.2);
  const buckets = [[1, easy], [2, k - easy - hard], [3, hard]];
  const picked = [];
  for (const [d, cnt] of buckets) {
    if (cnt <= 0) continue;
    picked.push(...shuffle(rows.filter(r => r.difficulty === d)).slice(0, cnt));
  }
  if (picked.length < k) {
    const have = new Set(picked.map(q => q.id));
    picked.push(...shuffle(rows.filter(q => !have.has(q.id))).slice(0, k - picked.length));
  }
  return picked;
}

// 每种题型内：连云港政策题（lyg_policy）占比 10%，其余从非政策题库抽取；
// 两部分各自保持难度 35/45/20 分布；默认 20/30/20 卷 → 政策题 2/3/2 共 7 题，正好占 10%
function pickQuestions(type, n) {
  const rows = db.prepare('SELECT * FROM questions WHERE type=? AND enabled=1').all(type);
  const lyg = rows.filter(r => r.category === 'lyg_policy');
  const other = rows.filter(r => r.category !== 'lyg_policy');
  const lygTarget = Math.round(n * 0.1);
  const picked = [...pickFromPool(lyg, lygTarget), ...pickFromPool(other, n - lygTarget)];
  if (picked.length < n) {
    const have = new Set(picked.map(q => q.id));
    picked.push(...shuffle(rows.filter(q => !have.has(q.id))).slice(0, n - picked.length));
  }
  return shuffle(picked);
}

function buildPaper(exam) {
  const items = [];
  const plan = [['single', exam.single_count], ['multi', exam.multi_count], ['judge', exam.judge_count]];
  for (const [type, n] of plan) {
    for (const q of pickQuestions(type, n)) {
      const opts = JSON.parse(q.options);
      items.push({ qid: q.id, type, points: SCORE[type], perm: shuffle(opts.map((_, i) => i)) });
    }
  }
  // 题目顺序固定为：单选 → 多选 → 判断（同一题型内随机）
  return items;
}

function paperForClient(attempt) {
  const paper = JSON.parse(attempt.paper);
  const draft = JSON.parse(attempt.draft || '[]');
  return {
    attemptId: attempt.id,
    examId: attempt.exam_id,
    durationSec: Math.max(0, Math.round((attempt.deadline - Math.max(now(), attempt.started_at)) / 1000)),
    resume: !!attempt.draft && draft.length > 0,
    questions: paper.map((item, idx) => {
      const q = db.prepare('SELECT id,type,category,difficulty,stem,options FROM questions WHERE id=?').get(item.qid);
      const opts = JSON.parse(q.options);
      return {
        idx, type: q.type, category: q.category, difficulty: q.difficulty,
        stem: q.stem, points: item.points,
        options: item.perm.map(i => opts[i])
      };
    })
  };
}

function grade(attempt, answers) {
  const paper = JSON.parse(attempt.paper);
  const detail = []; let score = 0, correctCount = 0;
  paper.forEach((item, idx) => {
    const q = db.prepare('SELECT * FROM questions WHERE id=?').get(item.qid);
    const opts = JSON.parse(q.options);
    const ans = JSON.parse(q.answer);
    const sel = Array.isArray(answers[idx]) ? answers[idx] : [];
    const selOrig = [...new Set(sel)].filter(i => Number.isInteger(i) && i >= 0 && i < item.perm.length).map(i => item.perm[i]);
    const ok = selOrig.length === ans.length && ans.every(a => selOrig.includes(a));
    if (ok) { score += item.points; correctCount++; }
    detail.push({
      idx, qid: q.id, type: q.type, category: q.category, stem: q.stem,
      options: opts, answer: ans, selected: selOrig.sort((a, b) => a - b),
      correct: ok, points: item.points, explanation: q.explanation
    });
  });
  return { score, correctCount, total: paper.length, detail };
}

function fmtTime(ms) {
  const d = new Date(ms); const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function getAttempt(id) { return db.prepare('SELECT * FROM attempts WHERE id=?').get(id); }
function saveResult(attempt, result, submittedAt) {
  db.prepare('UPDATE attempts SET submitted_at=?, score=?, detail=?, draft=? WHERE id=?')
    .run(fmtTime(submittedAt), result.score, JSON.stringify(result), '[]', attempt.id);
}

async function handleApi(req, res, u) {
  const p = u.pathname;
  const method = req.method;

  // ---------- 玩家：验证码与登录 ----------
  if (method === 'POST' && p === '/api/sms/send') {
    const b = await readBody(req);
    const phone = String(b && b.phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) return json(res, 400, { error: '手机号格式不正确' });
    const last = db.prepare('SELECT * FROM sms_codes WHERE phone=? ORDER BY id DESC LIMIT 1').get(phone);
    if (last) {
      const createdAt = new Date(last.created_at.replace(/-/g, '/')).getTime();
      if (now() - createdAt < SMS_RESEND_GAP) return json(res, 429, { error: '发送太频繁，请稍后再试' });
    }
    const code = sms.genCode();
    db.prepare('INSERT INTO sms_codes (phone, code, expires_at) VALUES (?,?,?)').run(phone, code, now() + SMS_TTL);
    const r = await sms.send(phone, code);
    return json(res, 200, { ok: true, mock: r.mock, devCode: r.mock ? r.code : undefined });
  }

  if (method === 'POST' && p === '/api/login') {
    const b = await readBody(req);
    const phone = String(b && b.phone || '').trim();
    const code = String(b && b.code || '').trim();
    const name = String(b && b.name || '').trim().slice(0, 30);
    if (!/^1\d{10}$/.test(phone)) return json(res, 400, { error: '手机号格式不正确' });
    const row = db.prepare("SELECT * FROM sms_codes WHERE phone=? AND code=? AND used=0 AND expires_at > ? ORDER BY id DESC LIMIT 1").get(phone, code, now());
    if (!row) return json(res, 400, { error: '验证码错误或已过期' });
    db.prepare('UPDATE sms_codes SET used=1 WHERE id=?').run(row.id);
    let user = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
    if (!user) { db.prepare('INSERT INTO users (phone, name) VALUES (?,?)').run(phone, name || ''); user = db.prepare('SELECT * FROM users WHERE phone=?').get(phone); }
    else if (name && user.name !== name) { db.prepare('UPDATE users SET name=? WHERE id=?').run(name, user.id); user.name = name; }
    const t = token(); playerSessions.set(t, { uid: user.id, expires: now() + SESSION_TTL });
    setCookie(res, 'sid', t);
    return json(res, 200, { ok: true, user: { id: user.id, phone: user.phone, name: user.name } });
  }

  if (method === 'POST' && p === '/api/logout') {
    const t = parseCookies(req).sid; if (t) playerSessions.delete(t);
    setCookie(res, 'sid', ''); return json(res, 200, { ok: true });
  }

  if (method === 'GET' && p === '/api/me') {
    const s = currentPlayer(req); if (!s) return json(res, 401, { error: '未登录' });
    const u = db.prepare('SELECT id, phone, name FROM users WHERE id=?').get(s.uid);
    return json(res, 200, { user: u });
  }

  // ---------- 玩家：场次与答题 ----------
  if (method === 'GET' && p === '/api/exams') {
    const s = currentPlayer(req); if (!s) return json(res, 401, { error: '未登录' });
    const exams = db.prepare("SELECT id, title, duration_min, single_count, multi_count, judge_count, status, start_time, started_at, ended_at FROM exams WHERE status IN ('running','ended') ORDER BY id DESC").all();
    for (const e of exams) {
      const a = db.prepare('SELECT id, submitted_at, score FROM attempts WHERE exam_id=? AND user_id=?').get(e.id, s.uid);
      e.myAttempt = a ? { id: a.id, submitted: !!a.submitted_at, score: a.score } : null;
    }
    return json(res, 200, { exams });
  }

  let m;
  if (method === 'POST' && (m = p.match(/^\/api\/exams\/(\d+)\/start$/))) {
    const s = currentPlayer(req); if (!s) return json(res, 401, { error: '未登录' });
    const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(m[1]);
    if (!exam) return json(res, 404, { error: '场次不存在' });
    if (exam.status !== 'running') return json(res, 400, { error: '该场次当前不在进行中' });
    let attempt = db.prepare('SELECT * FROM attempts WHERE exam_id=? AND user_id=?').get(exam.id, s.uid);
    if (attempt && attempt.submitted_at) {
      return json(res, 409, { error: '您已完成本场答题', result: JSON.parse(attempt.detail) });
    }
    if (!attempt) {
      const paper = buildPaper(exam);
      if (paper.length === 0) return json(res, 500, { error: '题库题量不足，请联系管理员' });
      db.prepare('INSERT INTO attempts (exam_id, user_id, paper, started_at, deadline) VALUES (?,?,?,?,?)')
        .run(exam.id, s.uid, JSON.stringify(paper), now(), now() + exam.duration_min * 60 * 1000);
      attempt = getAttempt(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    } else if (now() > attempt.deadline + SUBMIT_GRACE) {
      const result = grade(attempt, JSON.parse(attempt.draft || '[]'));
      saveResult(attempt, result, now());
      return json(res, 409, { error: '答题时间已结束，系统已自动交卷', result });
    }
    return json(res, 200, paperForClient(attempt));
  }

  if (method === 'POST' && (m = p.match(/^\/api\/attempts\/(\d+)\/save$/))) {
    const s = currentPlayer(req); if (!s) return json(res, 401, { error: '未登录' });
    const a = getAttempt(m[1]); if (!a || a.user_id !== s.uid) return json(res, 404, { error: '答卷不存在' });
    if (a.submitted_at) return json(res, 409, { error: '已交卷' });
    if (now() > a.deadline + SUBMIT_GRACE) return json(res, 409, { error: '已超时' });
    const b = await readBody(req);
    if (b && Array.isArray(b.answers)) db.prepare('UPDATE attempts SET draft=?, switch_count=? WHERE id=?').run(JSON.stringify(b.answers), Number(b.switchCount) || 0, a.id);
    return json(res, 200, { ok: true });
  }

  if (method === 'POST' && (m = p.match(/^\/api\/attempts\/(\d+)\/submit$/))) {
    const s = currentPlayer(req); if (!s) return json(res, 401, { error: '未登录' });
    const a = getAttempt(m[1]); if (!a || a.user_id !== s.uid) return json(res, 404, { error: '答卷不存在' });
    if (a.submitted_at) return json(res, 200, { ok: true, already: true, result: JSON.parse(a.detail) });
    const b = (await readBody(req)) || {};
    let answers = Array.isArray(b.answers) ? b.answers : JSON.parse(a.draft || '[]');
    const switchCount = Number(b.switchCount) || a.switch_count || 0;
    if (now() > a.deadline + SUBMIT_GRACE) answers = JSON.parse(a.draft || '[]'); // 超时后忽略迟交内容，按已保存草稿判分
    const result = grade(a, answers);
    db.prepare('UPDATE attempts SET switch_count=? WHERE id=?').run(switchCount, a.id);
    saveResult(a, result, now());
    return json(res, 200, { ok: true, result });
  }

  if (method === 'GET' && (m = p.match(/^\/api\/attempts\/(\d+)\/result$/))) {
    const s = currentPlayer(req); if (!s) return json(res, 401, { error: '未登录' });
    const a = getAttempt(m[1]); if (!a || a.user_id !== s.uid) return json(res, 404, { error: '答卷不存在' });
    if (!a.submitted_at) return json(res, 409, { error: '尚未交卷' });
    return json(res, 200, { result: JSON.parse(a.detail), switchCount: a.switch_count, submittedAt: a.submitted_at });
  }

  // ---------- 管理端 ----------
  if (method === 'POST' && p === '/api/admin/login') {
    const b = await readBody(req);
    const pass = String(b && b.password || '');
    if (sha256(pass) !== getMeta('admin_pass_sha')) return json(res, 401, { error: '密码错误' });
    const t = token(); adminSessions.set(t, { expires: now() + SESSION_TTL });
    setCookie(res, 'adminSid', t);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && p === '/api/admin/password') {
    if (!currentAdmin(req)) return json(res, 401, { error: '未登录' });
    const b = await readBody(req);
    if (sha256(String(b.old || '')) !== getMeta('admin_pass_sha')) return json(res, 400, { error: '原密码错误' });
    if (!/^\S{6,32}$/.test(String(b.next || ''))) return json(res, 400, { error: '新密码需6-32位' });
    setMeta('admin_pass_sha', sha256(String(b.next)));
    return json(res, 200, { ok: true });
  }

  const adminGuard = () => { if (!currentAdmin(req)) { json(res, 401, { error: '未登录' }); return false; } return true; };

  if (method === 'GET' && p === '/api/admin/stats') {
    if (!adminGuard()) return;
    const total = db.prepare('SELECT COUNT(*) c FROM questions WHERE enabled=1').get().c;
    const byType = db.prepare('SELECT type, COUNT(*) c FROM questions WHERE enabled=1 GROUP BY type').all();
    const byCat = db.prepare('SELECT category, COUNT(*) c FROM questions WHERE enabled=1 GROUP BY category').all();
    const byDiff = db.prepare('SELECT difficulty, COUNT(*) c FROM questions WHERE enabled=1 GROUP BY difficulty').all();
    const exams = db.prepare('SELECT COUNT(*) c FROM exams').get().c;
    const attempts = db.prepare('SELECT COUNT(*) c FROM attempts WHERE submitted_at IS NOT NULL').get().c;
    const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    return json(res, 200, { total, byType, byCat, byDiff, exams, attempts, users });
  }

  if (method === 'GET' && p === '/api/admin/questions') {
    if (!adminGuard()) return;
    const q = u.searchParams;
    const cond = ['enabled=1']; const args = [];
    if (q.get('type')) { cond.push('type=?'); args.push(q.get('type')); }
    if (q.get('category')) { cond.push('category=?'); args.push(q.get('category')); }
    if (q.get('difficulty')) { cond.push('difficulty=?'); args.push(q.get('difficulty')); }
    const kw = (q.get('q') || '').trim();
    if (kw) { cond.push('stem LIKE ?'); args.push(`%${kw}%`); }
    const page = Math.max(1, parseInt(q.get('page') || '1'));
    const pageSize = Math.min(100, parseInt(q.get('pageSize') || '20'));
    const where = 'WHERE ' + cond.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) c FROM questions ${where}`).get(...args).c;
    const rows = db.prepare(`SELECT * FROM questions ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
    return json(res, 200, { total, page, pageSize, list: rows.map(r => ({ ...r, options: JSON.parse(r.options), answer: JSON.parse(r.answer) })) });
  }

  function validQuestion(b) {
    if (!b || !['single', 'multi', 'judge'].includes(b.type)) return '题型不合法';
    if (!b.stem || !String(b.stem).trim()) return '题干不能为空';
    const opts = b.options;
    if (!Array.isArray(opts) || opts.length < 2 || opts.length > 6 || opts.some(o => !String(o).trim())) return '选项不完整';
    if (b.type === 'judge' && opts.length !== 2) return '判断题只能有2个选项（正确/错误）';
    const ans = b.answer;
    if (!Array.isArray(ans) || ans.length === 0 || ans.some(a => !Number.isInteger(a) || a < 0 || a >= opts.length)) return '答案不合法';
    if (b.type === 'multi' && ans.length < 2) return '多选题答案至少2个';
    if (b.type === 'single' && ans.length !== 1) return '单选题答案只能1个';
    if (b.type === 'judge' && ans.length !== 1) return '判断题答案只能1个';
    if (![1, 2, 3].includes(Number(b.difficulty))) return '难度须为1/2/3';
    return null;
  }

  if (method === 'GET' && (m = p.match(/^\/api\/admin\/questions\/(\d+)$/))) {
    if (!adminGuard()) return;
    const row = db.prepare('SELECT * FROM questions WHERE id=? AND enabled=1').get(m[1]);
    if (!row) return json(res, 404, { error: '题目不存在' });
    return json(res, 200, { question: { ...row, options: JSON.parse(row.options), answer: JSON.parse(row.answer) } });
  }

  if (method === 'POST' && p === '/api/admin/questions') {
    if (!adminGuard()) return;
    const b = await readBody(req);
    const err = validQuestion(b); if (err) return json(res, 400, { error: err });
    const r = db.prepare('INSERT INTO questions (type, category, difficulty, stem, options, answer, explanation) VALUES (?,?,?,?,?,?,?)')
      .run(b.type, String(b.category || 'other'), Number(b.difficulty), String(b.stem).trim(), JSON.stringify(b.options), JSON.stringify([...new Set(b.answer)].sort((x, y) => x - y)), String(b.explanation || ''));
    return json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
  }

  if (method === 'POST' && p === '/api/admin/questions/import') {
    if (!adminGuard()) return;
    const b = await readBody(req);
    const list = b && b.list;
    if (!Array.isArray(list) || list.length === 0) return json(res, 400, { error: '导入数据为空' });
    let ok = 0; const errors = [];
    const insert = db.prepare('INSERT INTO questions (type, category, difficulty, stem, options, answer, explanation) VALUES (?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    try {
      list.forEach((q, i) => {
        const err = validQuestion(q);
        if (err) { errors.push(`第${i + 1}题：${err}`); return; }
        insert.run(q.type, String(q.category || 'other'), Number(q.difficulty), String(q.stem).trim(), JSON.stringify(q.options), JSON.stringify([...new Set(q.answer)].sort((x, y) => x - y)), String(q.explanation || ''));
        ok++;
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return json(res, 200, { ok: true, imported: ok, errors });
  }

  if (method === 'PUT' && (m = p.match(/^\/api\/admin\/questions\/(\d+)$/))) {
    if (!adminGuard()) return;
    const row = db.prepare('SELECT * FROM questions WHERE id=?').get(m[1]);
    if (!row) return json(res, 404, { error: '题目不存在' });
    const b = await readBody(req);
    const err = validQuestion(b); if (err) return json(res, 400, { error: err });
    db.prepare('UPDATE questions SET type=?, category=?, difficulty=?, stem=?, options=?, answer=?, explanation=? WHERE id=?')
      .run(b.type, String(b.category || 'other'), Number(b.difficulty), String(b.stem).trim(), JSON.stringify(b.options), JSON.stringify([...new Set(b.answer)].sort((x, y) => x - y)), String(b.explanation || ''), row.id);
    return json(res, 200, { ok: true });
  }

  if (method === 'DELETE' && (m = p.match(/^\/api\/admin\/questions\/(\d+)$/))) {
    if (!adminGuard()) return;
    db.prepare('UPDATE questions SET enabled=0 WHERE id=?').run(m[1]);
    return json(res, 200, { ok: true });
  }

  if (method === 'GET' && p === '/api/admin/exams') {
    if (!adminGuard()) return;
    const rows = db.prepare('SELECT * FROM exams ORDER BY id DESC').all();
    for (const e of rows) {
      const c = db.prepare('SELECT COUNT(*) c FROM attempts WHERE exam_id=?').get(e.id).c;
      const done = db.prepare('SELECT COUNT(*) c FROM attempts WHERE exam_id=? AND submitted_at IS NOT NULL').get(e.id).c;
      const avg = db.prepare('SELECT AVG(score) a FROM attempts WHERE exam_id=? AND submitted_at IS NOT NULL').get(e.id).a;
      e.attempts = c; e.submitted = done; e.avgScore = avg == null ? null : Math.round(avg * 100) / 100;
    }
    return json(res, 200, { exams: rows });
  }

  if (method === 'POST' && p === '/api/admin/exams') {
    if (!adminGuard()) return;
    const b = await readBody(req);
    const title = String(b && b.title || '').trim();
    const dur = parseInt(b && b.duration_min), sc = parseInt(b && b.single_count), mc = parseInt(b && b.multi_count), jc = parseInt(b && b.judge_count);
    const startTime = b && b.start_time ? String(b.start_time).trim() : null;
    if (!title) return json(res, 400, { error: '请填写场次名称' });
    if (!(dur >= 5 && dur <= 300)) return json(res, 400, { error: '时长需在5-300分钟之间' });
    if (!(sc >= 0 && mc >= 0 && jc >= 0) || sc + mc + jc < 1) return json(res, 400, { error: '题数配置不合法' });
    if (sc * 1 + mc * 2 + jc * 1 > 100) return json(res, 400, { error: `当前配置满分为 ${sc + mc * 2 + jc} 分，超过100分` });
    db.prepare('INSERT INTO exams (title, duration_min, single_count, multi_count, judge_count, start_time) VALUES (?,?,?,?,?,?)').run(title, dur, sc, mc, jc, startTime);
    return json(res, 200, { ok: true });
  }

  if (method === 'POST' && (m = p.match(/^\/api\/admin\/exams\/(\d+)\/(start|end)$/))) {
    if (!adminGuard()) return;
    const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(m[1]);
    if (!exam) return json(res, 404, { error: '场次不存在' });
    if (m[2] === 'start') {
      const need = { single: exam.single_count, multi: exam.multi_count, judge: exam.judge_count };
      for (const [t, n] of Object.entries(need)) {
        const have = db.prepare('SELECT COUNT(*) c FROM questions WHERE type=? AND enabled=1').get(t).c;
        if (have < n) return json(res, 400, { error: `题库${t === 'single' ? '单选' : t === 'multi' ? '多选' : '判断'}题仅 ${have} 题，不足 ${n} 题` });
      }
      // 如果设了 start_time/end_time，开始时自动设为 running 状态
      db.prepare("UPDATE exams SET status='running', started_at=datetime('now','localtime'), ended_at=NULL WHERE id=?").run(exam.id);
    } else {
      db.prepare("UPDATE exams SET status='ended', ended_at=datetime('now','localtime') WHERE id=?").run(exam.id);
    }
    return json(res, 200, { ok: true });
  }

  if (method === 'GET' && (m = p.match(/^\/api\/admin\/exams\/(\d+)\/results$/))) {
    if (!adminGuard()) return;
    const rows = db.prepare(`SELECT a.id, a.score, a.submitted_at, a.started_at, a.switch_count, u.phone, u.name
      FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.exam_id=? ORDER BY a.score DESC, a.submitted_at ASC`).all(m[1]);
    return json(res, 200, { list: rows });
  }

  if (method === 'GET' && (m = p.match(/^\/api\/admin\/exams\/(\d+)\/export$/))) {
    if (!adminGuard()) return;
    const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(m[1]);
    if (!exam) return json(res, 404, { error: '场次不存在' });
    const rows = db.prepare(`SELECT u.name, u.phone, a.score, a.submitted_at, a.started_at, a.switch_count
      FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.exam_id=? AND a.submitted_at IS NOT NULL ORDER BY a.score DESC`).all(m[1]);
    const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = ['排名,姓名,手机号,得分,交卷时间,用时(秒),切屏次数'];
    rows.forEach((r, i) => {
      const sub = r.submitted_at;
      const subMs = typeof sub === 'number' ? sub : (sub ? new Date(String(sub).replace(/-/g, '/')).getTime() : null);
      const subStr = sub == null ? '' : (typeof sub === 'number' ? fmtTime(sub) : sub);
      const used = subMs != null ? Math.max(0, Math.round((subMs - r.started_at) / 1000)) : '';
      lines.push([i + 1, r.name || '', r.phone, r.score, subStr, used, r.switch_count].map(esc).join(','));
    });
    const csv = '\uFEFF' + lines.join('\r\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="results-${m[1]}.csv"` });
    return res.end(csv);
  }

  return json(res, 404, { error: '接口不存在' });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (u.pathname.startsWith('/api/')) return await handleApi(req, res, u);
    return serveStatic(req, res, u.pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) return json(res, 500, { error: '服务器内部错误' });
  }
});

server.listen(PORT, () => {
  console.log(`答题系统已启动: http://localhost:${PORT}`);
  console.log(`管理后台: http://localhost:${PORT}/admin  (初始密码 admin888)`);
  console.log(`短信模式: ${sms.SMS_MODE}`);
});
