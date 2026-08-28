const path = require('node:path');
const fs = require('node:fs');
const db = require('./db');

// 首次启动时导入 server/data/questions/ 下的 JSON 题库种子文件，
// 并创建一个演示场次。之后题库完全由管理后台维护，不会重复导入。
function seed() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM questions').get().c;
  if (count > 0) return;

  const dir = path.join(__dirname, 'data', 'questions');
  if (!fs.existsSync(dir)) return;
  const insert = db.prepare(
    'INSERT INTO questions (type, category, difficulty, stem, options, answer, explanation) VALUES (?,?,?,?,?,?,?)'
  );
  let total = 0;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json')).sort()) {
    const list = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    db.exec('BEGIN');
    try {
      for (const q of list) {
        if (!q.stem || !Array.isArray(q.options) || !Array.isArray(q.answer)) continue;
        insert.run(
          q.type,
          q.category,
          q.difficulty || 2,
          q.stem,
          JSON.stringify(q.options),
          JSON.stringify(q.answer),
          q.explanation || ''
        );
        total++;
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  console.log(`[SEED] 导入题库 ${total} 题`);

  const examCount = db.prepare('SELECT COUNT(*) AS c FROM exams').get().c;
  if (examCount === 0 && total > 0) {
    db.prepare(
      "INSERT INTO exams (title, duration_min, single_count, multi_count, judge_count, status, started_at) VALUES (?,?,?,?,?,'running',datetime('now','localtime'))"
    ).run('连云港住建局人工智能科普答题（演示场次）', 60, 20, 30, 20);
    console.log('[SEED] 已创建演示场次（进行中）');
  }
}

module.exports = { seed };
