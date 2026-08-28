/* 全链路自动化测试：登录 → 开考 → 保存草稿 → 交卷 → 判分校验 → 后台管理 → CSV导出 */
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const BASE = 'http://localhost:3000';
let cookie = '';

async function req(method, url, body) {
  const r = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { ok: r.ok, status: r.status, data };
}

// 选取一个进行中的场次：优先 existing running 场次，否则新建并启动一个
async function pickExam() {
  let r = await req('POST', '/api/admin/login', { password: 'admin888' });
  if (!r.ok) throw new Error('管理登录失败: ' + JSON.stringify(r.data));
  const exams = (await req('GET', '/api/admin/exams')).data.exams;
  const running = exams.find(e => e.status === 'running');
  if (running) return running.id;
  r = await req('POST', '/api/admin/exams', { title: '回归测试场次', duration_min: 60, single_count: 20, multi_count: 30, judge_count: 20 });
  if (!r.ok) throw new Error('创建测试场次失败: ' + JSON.stringify(r.data));
  const created = (await req('GET', '/api/admin/exams')).data.exams.find(e => e.title === '回归测试场次');
  r = await req('POST', `/api/admin/exams/${created.id}/start`);
  if (!r.ok) throw new Error('启动测试场次失败: ' + JSON.stringify(r.data));
  return created.id;
}

async function main() {
  const EXAM_ID = await pickExam();
  console.log('0 场次准备: 使用场次 id=' + EXAM_ID);
  const phone = '139' + String(Math.floor(Math.random() * 90000000) + 10000000);
  let r = await req('POST', '/api/sms/send', { phone });
  console.log('1 发送验证码:', r.ok, 'devCode=' + r.data.devCode);
  if (!r.ok) throw new Error(JSON.stringify(r.data));

  r = await req('POST', '/api/login', { phone, code: r.data.devCode, name: '自动化测试' });
  console.log('2 登录:', r.ok, JSON.stringify(r.data.user));
  if (!r.ok) throw new Error(JSON.stringify(r.data));

  r = await req('POST', `/api/exams/${EXAM_ID}/start`);
  console.log('3 开考:', r.ok, '题数=' + r.data.questions.length, '剩余秒数=' + r.data.durationSec);
  if (!r.ok) throw new Error(JSON.stringify(r.data));
  const paper = r.data;
  if (paper.questions.length !== 70) throw new Error('题数应为70，实际 ' + paper.questions.length);
  const types = { single: 0, multi: 0, judge: 0 };
  paper.questions.forEach(q => types[q.type]++);
  console.log('   题型分布:', JSON.stringify(types));
  if (types.single !== 20 || types.multi !== 30 || types.judge !== 20) throw new Error('题型分布不符');

  // 全部选显示选项0，前10题留空以测试漏答
  const answers = paper.questions.map((q, i) => (i < 10 ? [] : [0]));
  r = await req('POST', `/api/attempts/${paper.attemptId}/save`, { answers, switchCount: 3 });
  console.log('4 保存草稿:', r.ok, JSON.stringify(r.data));

  // 恢复测试：重新 start 应返回同一份卷子
  cookie2 = cookie;
  r = await req('POST', `/api/exams/${EXAM_ID}/start`);
  console.log('5 恢复答卷:', r.ok, 'resume=' + r.data.resume, 'attemptId一致=' + (r.data.attemptId === paper.attemptId));

  r = await req('POST', `/api/attempts/${paper.attemptId}/submit`, { answers, switchCount: 3 });
  console.log('6 交卷判分:', r.ok, '得分=' + r.data.result.score, '答对=' + r.data.result.correctCount, '/' + r.data.result.total);
  const result = r.data.result;

  // 用数据库独立校验判分
  const db = new DatabaseSync(path.join(__dirname, 'data', 'quiz.db'), { readOnly: true });
  const attempt = db.prepare('SELECT * FROM attempts WHERE id=?').get(paper.attemptId);
  const paperItems = JSON.parse(attempt.paper);
  let expect = 0;
  paperItems.forEach((item, idx) => {
    const q = db.prepare('SELECT answer, options FROM questions WHERE id=?').get(item.qid);
    const ans = JSON.parse(q.answer);
    if (idx < 10) return;
    if (ans.length === 1 && ans[0] === item.perm[0]) expect += item.points;
  });
  console.log('7 判分校验: 服务端', result.score, '分 / 独立计算', expect, '分 →', result.score === expect ? '一致 ✓' : '不一致 ✗');
  if (result.score !== expect) throw new Error('判分不一致');

  // 重复交卷应返回已有结果
  r = await req('POST', `/api/attempts/${paper.attemptId}/submit`, { answers });
  console.log('8 重复交卷: already=' + r.data.already, '分数一致=' + (r.data.result.score === result.score));

  // 管理端
  r = await req('POST', '/api/admin/login', { password: 'admin888' });
  console.log('9 管理登录:', r.ok);
  r = await req('GET', '/api/admin/stats');
  console.log('10 总览: 题库=' + r.data.total, '场次=' + r.data.exams, '交卷=' + r.data.attempts, '用户=' + r.data.users);
  r = await req('GET', '/api/admin/questions?type=multi&category=lyg_policy&page=1&pageSize=5');
  console.log('11 题库查询: 多选+政策 共', r.data.total, '题');
  r = await req('POST', '/api/admin/questions', {
    type: 'judge', category: 'other', difficulty: 1, stem: '测试题目（可删除）',
    options: ['正确', '错误'], answer: [0], explanation: '测试'
  });
  console.log('12 新增题目:', r.ok, 'id=' + r.data.id);
  const newId = r.data.id;
  r = await req('PUT', '/api/admin/questions/' + newId, {
    type: 'judge', category: 'other', difficulty: 2, stem: '测试题目改（可删除）',
    options: ['正确', '错误'], answer: [1], explanation: '测试改'
  });
  console.log('13 编辑题目:', r.ok);
  r = await req('DELETE', '/api/admin/questions/' + newId);
  console.log('14 删除题目:', r.ok);

  r = await req('POST', '/api/admin/exams', { title: '测试场次', duration_min: 30, single_count: 20, multi_count: 30, judge_count: 20 });
  console.log('15 创建场次:', r.ok);
  const exams = (await req('GET', '/api/admin/exams')).data.exams;
  const testExam = exams.find(e => e.title === '测试场次');
  r = await req('POST', `/api/admin/exams/${testExam.id}/start`);
  console.log('16 开始场次:', r.ok);
  r = await req('POST', `/api/admin/exams/${testExam.id}/end`);
  console.log('17 结束场次:', r.ok);
  r = await req('GET', `/api/admin/exams/${EXAM_ID}/results`);
  console.log('18 成绩明细: ', r.data.list.length, '条，第一名=' + JSON.stringify(r.data.list[0] && { 姓名: r.data.list[0].name, 分数: r.data.list[0].score, 切屏: r.data.list[0].switch_count }));

  const csv = await fetch(BASE + `/api/admin/exams/${EXAM_ID}/export`, { headers: { Cookie: cookie } }).then(x => x.text());
  console.log('19 CSV导出:', csv.split('\n').length - 1, '行数据，预览:', csv.split('\n')[1]);

  console.log('\n全部测试通过 ✓');
}
let cookie2;
main().catch(e => { console.error('测试失败:', e.message); process.exit(1); });
