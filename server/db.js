const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'quiz.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sms_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  code TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK(type IN ('single','multi','judge')),
  category TEXT NOT NULL,
  difficulty INTEGER NOT NULL CHECK(difficulty IN (1,2,3)),
  stem TEXT NOT NULL,
  options TEXT NOT NULL,
  answer TEXT NOT NULL,
  explanation TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 60,
  single_count INTEGER NOT NULL DEFAULT 20,
  multi_count INTEGER NOT NULL DEFAULT 30,
  judge_count INTEGER NOT NULL DEFAULT 20,
  status TEXT NOT NULL DEFAULT 'created' CHECK(status IN ('created','running','ended')),
  start_time TEXT,
  end_time TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  started_at TEXT,
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  paper TEXT NOT NULL,
  draft TEXT DEFAULT '[]',
  switch_count INTEGER DEFAULT 0,
  started_at INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  submitted_at TEXT,
  score REAL,
  detail TEXT,
  UNIQUE(exam_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_questions_type ON questions(type, difficulty, enabled);
CREATE INDEX IF NOT EXISTS idx_attempts_exam ON attempts(exam_id);
`);

// 兼容已有数据库：如果 exams 表缺少 start_time/end_time 列则自动添加
try {
  const cols = db.prepare('PRAGMA table_info(exams)').all();
  const names = cols.map(c => c.name);
  if (!names.includes('start_time')) db.exec('ALTER TABLE exams ADD COLUMN start_time TEXT');
  if (!names.includes('end_time')) db.exec('ALTER TABLE exams ADD COLUMN end_time TEXT');
} catch (e) { /* 首次创建表时无需 ALTER */ }

module.exports = db;
