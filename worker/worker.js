// 人工智能科普答题系统 - Cloudflare Workers 版本
// 从原 Node.js 版适配：node:sqlite -> D1, node:http -> fetch handler, node:fs -> 内嵌静态资源

const SCORE = { single: 1, multi: 2, judge: 1 };
const SESSION_TTL = 12 * 3600 * 1000;
const SMS_TTL = 5 * 60 * 1000;
const SMS_RESEND_GAP = 60 * 1000;
const SUBMIT_GRACE = 30 * 1000;

// ====== 静态资源 ======
const HTML_INDEX = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="format-detection" content="telephone=no">
<title>人工智能科普答题</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<div class="page">

  <!-- 登录 -->
  <div id="scr-login">
    <div class="brand">
      <h1>人工智能科普答题</h1>
      <p>连云港市住房和城乡建设局</p>
    </div>
    <div class="card">
      <div class="form-item">
        <label>手机号</label>
        <input id="in-phone" type="tel" maxlength="11" placeholder="请输入手机号" autocomplete="tel">
      </div>
      <div class="form-item">
        <label>姓名（选填，用于成绩展示）</label>
        <input id="in-name" type="text" maxlength="30" placeholder="请输入姓名">
      </div>
      <div class="form-item">
        <label>短信验证码</label>
        <div class="code-row">
          <input id="in-code" type="text" maxlength="6" placeholder="6位验证码" autocomplete="one-time-code">
          <button id="btn-send" class="btn btn-outline" type="button">获取验证码</button>
        </div>
        <div class="tip" id="sms-tip">验证码5分钟内有效</div>
      </div>
      <div class="error-msg" id="login-err"></div>
      <button id="btn-login" class="btn btn-block" type="button">登 录</button>
    </div>
  </div>

  <!-- 场次列表 -->
  <div id="scr-exams" class="hidden">
    <div class="brand"><h1>答题场次</h1><p id="user-hello"></p></div>
    <div class="card" id="exam-list"></div>
    <div style="text-align:center;margin-top:18px"><button class="btn btn-outline btn-sm" id="btn-logout">退出登录</button></div>
  </div>

  <!-- 考前等待 -->
  <div id="scr-wait" class="hidden">
    <div class="card" style="text-align:center;padding:40px 20px">
      <div style="font-size:18px;font-weight:600;margin-bottom:8px" id="wait-title">考试即将开始</div>
      <div style="font-size:42px;font-weight:700;color:#0066CC;letter-spacing:4px;margin:20px 0" id="wait-countdown">--:--:--</div>
      <div style="color:#6B7280;font-size:14px" id="wait-tip">请耐心等待</div>
    </div>
    <button class="btn btn-outline btn-block" id="btn-wait-back" style="margin-top:16px">返回场次列表</button>
  </div>

  <!-- 答题 -->
  <div id="scr-quiz" class="hidden">
    <div class="quiz-top">
      <span class="progress-txt" id="q-progress">第 1 / 70 题</span>
      <span class="timer" id="q-timer">60:00</span>
    </div>
    <div class="progress-bar"><i id="q-bar" style="width:0%"></i></div>
    <div class="quiz-body">
      <aside class="quiz-side card">
        <div class="card-title">答题卡</div>
        <div class="side-progress" id="q-side-progress">已答 0 / 70</div>
        <div class="grid" id="q-grid"></div>
        <button class="btn btn-danger btn-block" id="btn-submit" style="margin-top:14px">交 卷</button>
      </aside>
      <main class="quiz-main">
        <div class="card">
          <div class="q-head">
            <span class="q-type" id="q-type">单选题</span>
            <span class="q-pts" id="q-pts">1分</span>
          </div>
          <div class="stem" id="q-stem"></div>
          <div class="opts" id="q-opts"></div>
        </div>
        <div class="quiz-nav">
          <button class="btn btn-outline" id="btn-prev">上一题</button>
          <button class="btn" id="btn-next">下一题</button>
        </div>
        <div class="error-msg" id="quiz-err"></div>
      </main>
    </div>
  </div>

  <!-- 成绩 -->
  <div id="scr-result" class="hidden">
    <div class="card" style="text-align:center;padding:40px 20px">
      <div style="font-size:28px;font-weight:700;color:#1D9E75;margin-bottom:12px">答题结束</div>
      <div style="color:#6B7280;font-size:15px">感谢您的参与</div>
    </div>
    <button class="btn btn-outline btn-block" id="btn-back" style="margin-top:16px">返回场次列表</button>
  </div>

</div>
<script src="/player.js"></script>
</body>
</html>
`;
const HTML_ADMIN = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>答题系统管理后台</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<div class="page page-admin">

  <!-- 登录 -->
  <div id="a-login">
    <div class="brand"><h1>答题系统管理后台</h1><p>连云港市住房和城乡建设局</p></div>
    <div class="card" style="max-width:380px;margin:0 auto">
      <div class="form-item">
        <label>管理密码</label>
        <input id="a-pass" type="password" placeholder="请输入管理密码">
      </div>
      <div class="error-msg" id="a-err"></div>
      <button class="btn btn-block" id="a-btn-login">登 录</button>
    </div>
  </div>

  <!-- 主界面 -->
  <div id="a-main" class="hidden">
    <div class="tabs">
      <button class="active" data-tab="stats">数据总览</button>
      <button data-tab="questions">题库管理</button>
      <button data-tab="exams">场次管理</button>
      <button data-tab="account">账号设置</button>
    </div>

    <div id="tab-stats">
      <div class="card">
        <div class="card-title">题库与系统概况</div>
        <div class="stats-grid" id="stats-grid"></div>
      </div>
    </div>

    <div id="tab-questions" class="hidden">
      <div class="card">
        <div class="filter-bar">
          <select id="f-type">
            <option value="">全部题型</option><option value="single">单选题</option>
            <option value="multi">多选题</option><option value="judge">判断题</option>
          </select>
          <select id="f-cat">
            <option value="">全部分类</option><option value="lyg_policy">连云港政策</option>
            <option value="ai_office">AI办公科普</option><option value="ai_general">通用AI常识</option>
            <option value="other">其他</option>
          </select>
          <select id="f-diff">
            <option value="">全部难度</option><option value="1">基础</option>
            <option value="2">进阶</option><option value="3">挑战</option>
          </select>
          <input id="f-kw" placeholder="搜索题干关键词">
          <button class="btn btn-sm" id="f-search">搜索</button>
          <button class="btn btn-sm" id="q-add">+ 新增题目</button>
          <button class="btn btn-outline btn-sm" id="q-import">批量导入</button>
        </div>
        <div style="overflow:auto">
        <table id="q-table">
          <thead><tr><th>ID</th><th>题型</th><th>分类</th><th>难度</th><th>题干</th><th>操作</th></tr></thead>
          <tbody></tbody>
        </table>
        </div>
        <div class="pager">
          <span id="q-total"></span>
          <button class="btn btn-outline btn-sm" id="q-prev">上一页</button>
          <span id="q-page"></span>
          <button class="btn btn-outline btn-sm" id="q-next">下一页</button>
        </div>
      </div>
    </div>

    <div id="tab-exams" class="hidden">
      <div class="card">
        <div class="card-title">创建答题场次</div>
        <div class="filter-bar" style="align-items:flex-end;flex-wrap:wrap">
          <div class="form-item" style="margin:0"><label>场次名称</label><input id="e-title" style="width:220px" placeholder="如：2026年人工智能科普答题"></div>
          <div class="form-item" style="margin:0"><label>总时长(分钟)</label><input id="e-dur" type="number" style="width:90px" value="60"></div>
          <div class="form-item" style="margin:0"><label>单选题数(1分)</label><input id="e-sc" type="number" style="width:80px" value="20"></div>
          <div class="form-item" style="margin:0"><label>多选题数(2分)</label><input id="e-mc" type="number" style="width:80px" value="30"></div>
          <div class="form-item" style="margin:0"><label>判断题数(1分)</label><input id="e-jc" type="number" style="width:80px" value="20"></div>
          <div class="form-item" style="margin:0"><label>开始时间（可选）</label><input id="e-start" type="datetime-local" style="width:180px"></div>
          <button class="btn btn-sm" id="e-create">创建</button>
        </div>
        <div class="tip">当前默认配置：70题满分100分。创建后为"未开始"状态，点击"开始"后选手方可进入。设置开始时间后，学生端进入场次将显示距离开始时间的倒计时，时间到才能开始答题。</div>
      </div>
      <div class="card">
        <div class="card-title">场次列表</div>
        <table id="e-table">
          <thead><tr><th>ID</th><th>名称</th><th>配置</th><th>开始时间</th><th>状态</th><th>交卷/参加</th><th>平均分</th><th>操作</th></tr></thead>
          <tbody></tbody>
        </table>
      </div>
      <div class="card hidden" id="res-card">
        <div class="card-title" id="res-title">成绩明细</div>
        <div style="overflow:auto">
        <table id="res-table">
          <thead><tr><th>排名</th><th>姓名</th><th>手机号</th><th>得分</th><th>交卷时间</th><th>切屏次数</th></tr></thead>
          <tbody></tbody>
        </table>
        </div>
      </div>
    </div>

    <div id="tab-account" class="hidden">
      <div class="card" style="max-width:400px">
        <div class="card-title">修改管理密码</div>
        <div class="form-item"><label>原密码</label><input id="p-old" type="password"></div>
        <div class="form-item"><label>新密码（6-32位）</label><input id="p-new" type="password"></div>
        <div class="error-msg" id="p-err"></div>
        <button class="btn" id="p-save">保存</button>
      </div>
    </div>
  </div>

</div>

<!-- 题目编辑弹窗 -->
<div class="modal-mask hidden" id="q-modal">
  <div class="modal">
    <h3 id="qm-title">新增题目</h3>
    <div class="form-item"><label>题型</label>
      <select id="qm-type"><option value="single">单选题</option><option value="multi">多选题</option><option value="judge">判断题</option></select>
    </div>
    <div class="form-item"><label>分类</label>
      <select id="qm-cat">
        <option value="lyg_policy">连云港政策</option>
        <option value="ai_office">AI办公科普</option>
        <option value="ai_general">通用AI常识</option>
        <option value="other">其他</option>
      </select>
    </div>
    <div class="form-item"><label>难度</label>
      <select id="qm-diff"><option value="1">基础</option><option value="2" selected>进阶</option><option value="3">挑战</option></select>
    </div>
    <div class="form-item"><label>题干</label><textarea id="qm-stem" rows="3"></textarea></div>
    <div class="form-item"><label>选项（勾选正确答案；判断题自动为“正确/错误”两个选项，勾选其一）</label>
      <div id="qm-opts"></div>
      <button class="btn btn-outline btn-sm" id="qm-addopt" style="margin-top:8px">+ 添加选项</button>
    </div>
    <div class="form-item"><label>解析（交卷后向选手展示）</label><textarea id="qm-exp" rows="2"></textarea></div>
    <div class="error-msg" id="qm-err"></div>
    <div class="actions">
      <button class="btn btn-outline" id="qm-cancel">取消</button>
      <button class="btn" id="qm-save">保存</button>
    </div>
  </div>
</div>

<!-- 批量导入弹窗 -->
<div class="modal-mask hidden" id="im-modal">
  <div class="modal">
    <h3>批量导入题目（JSON）</h3>
    <div class="tip" style="margin-bottom:8px">格式：<code>[{"type":"single","category":"ai_office","difficulty":1,"stem":"…","options":["A","B","C","D"],"answer":[0],"explanation":"…"}]</code>，多选题 answer 至少2个下标，判断题 options 为 ["正确","错误"]。</div>
    <textarea id="im-text" rows="12" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;font-family:Consolas,monospace;font-size:12.5px"></textarea>
    <div class="error-msg" id="im-err"></div>
    <div class="actions">
      <button class="btn btn-outline" id="im-cancel">取消</button>
      <button class="btn" id="im-go">导入</button>
    </div>
  </div>
</div>

<script src="/admin.js"></script>
</body>
</html>
`;
const CSS_STYLE = `:root {
  --primary: #185FA5;
  --primary-dark: #0C447C;
  --primary-light: #E6F1FB;
  --success: #1D9E75;
  --danger: #A32D2D;
  --warning: #854F0B;
  --bg: #F4F6F9;
  --card: #FFFFFF;
  --border: #E3E7ED;
  --text: #24292F;
  --muted: #6B7280;
  --radius: 10px;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { height: 100%; }
body {
  font-family: "PingFang SC", "Microsoft YaHei", -apple-system, "Segoe UI", sans-serif;
  background: var(--bg); color: var(--text); line-height: 1.6; font-size: 15px;
}
.page { max-width: 640px; margin: 0 auto; padding: 18px 14px 40px; min-height: 100%; }
.page-admin { max-width: 1000px; }
.hidden { display: none !important; }

.brand { text-align: center; padding: 26px 0 6px; }
.brand h1 { font-size: 21px; color: var(--primary-dark); font-weight: 600; letter-spacing: 1px; }
.brand p { color: var(--muted); font-size: 13px; margin-top: 4px; }

.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 18px; }
.card + .card { margin-top: 14px; }
.card-title { font-size: 16px; font-weight: 600; color: var(--primary-dark); margin-bottom: 12px; }

.btn {
  display: inline-block; border: none; border-radius: 8px; cursor: pointer;
  padding: 10px 20px; font-size: 15px; background: var(--primary); color: #fff;
  transition: opacity .15s; text-align: center; font-family: inherit;
}
.btn:hover { opacity: .88; }
.btn:disabled { background: #B9C3CE; cursor: not-allowed; }
.btn-block { display: block; width: 100%; }
.btn-outline { background: #fff; color: var(--primary); border: 1px solid var(--primary); }
.btn-danger { background: var(--danger); }
.btn-sm { padding: 5px 12px; font-size: 13px; border-radius: 6px; }

.form-item { margin-bottom: 16px; }
.form-item label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 6px; }
.form-item input, .form-item select, .form-item textarea {
  width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px;
  font-size: 15px; font-family: inherit; background: #fff; color: var(--text);
}
.form-item input:focus, .form-item select:focus, .form-item textarea:focus { outline: none; border-color: var(--primary); }
.code-row { display: flex; gap: 10px; }
.code-row input { flex: 1; }
.code-row .btn { white-space: nowrap; padding: 10px 14px; font-size: 14px; }

.tip { font-size: 12px; color: var(--muted); margin-top: 8px; }
.tip .devcode { color: var(--warning); font-weight: 600; }
.error-msg { color: var(--danger); font-size: 13px; margin-top: 10px; min-height: 18px; }
.ok-msg { color: var(--success); font-size: 13px; }

.exam-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 14px 0; border-bottom: 1px solid var(--border); }
.exam-item:last-child { border-bottom: none; }
.exam-info h3 { font-size: 15px; font-weight: 600; }
.exam-info .meta { font-size: 12px; color: var(--muted); margin-top: 3px; }
.badge { display: inline-block; font-size: 11px; padding: 1px 8px; border-radius: 99px; margin-right: 6px; }
.badge-run { background: #E1F5EE; color: #0F6E56; }
.badge-end { background: #F1EFE8; color: #6B7280; }
.badge-score { background: var(--primary-light); color: var(--primary-dark); font-weight: 600; }

/* 答题页 */
.quiz-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.timer { font-size: 20px; font-weight: 700; color: var(--primary-dark); font-variant-numeric: tabular-nums; }
.timer.warn { color: var(--danger); }
.progress-txt { color: var(--muted); font-size: 13px; }
.progress-bar { height: 5px; background: var(--border); border-radius: 3px; overflow: hidden; margin-bottom: 16px; }
.progress-bar i { display: block; height: 100%; background: var(--primary); transition: width .3s; }

.q-head { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
.q-type { font-size: 14px; padding: 3px 11px; border-radius: 5px; background: var(--primary-light); color: var(--primary-dark); font-weight: 600; }
.q-type.multi { background: #FAEEDA; color: #854F0B; }
.q-type.judge { background: #E1F5EE; color: #0F6E56; }
.q-pts { font-size: 14px; color: var(--muted); }
.q-diff { font-size: 13px; color: var(--muted); margin-left: auto; }
.stem { font-size: 20px; font-weight: 600; margin-bottom: 24px; white-space: pre-wrap; line-height: 1.75; }

.opts { display: flex; flex-direction: column; gap: 13px; }
.opt {
  display: flex; gap: 14px; align-items: flex-start; padding: 16px 18px;
  border: 1px solid var(--border); border-radius: 8px; cursor: pointer; background: #fff;
  font-size: 17px; line-height: 1.65;
}
.opt:hover { border-color: var(--primary); }
.opt .mark { width: 26px; height: 26px; border: 1.5px solid #C6CDD6; border-radius: 50%; flex: none; margin-top: 1px; display: flex; align-items: center; justify-content: center; font-size: 13px; color: #fff; }
.opt.multi .mark { border-radius: 5px; }
.opt.selected { border-color: var(--primary); background: var(--primary-light); }
.opt.selected .mark { background: var(--primary); border-color: var(--primary); }

.quiz-nav { display: flex; gap: 10px; margin-top: 18px; }
.quiz-nav .btn { flex: 1; }

/* 答题页双栏布局：左答题卡 + 右题目区 */
body.quiz-mode .page { max-width: 1160px; padding-left: 12px; padding-right: 12px; }
.quiz-body { display: grid; grid-template-columns: 270px 1fr; gap: 16px; align-items: start; }
.quiz-main .card { padding: 24px; }
.quiz-side { position: sticky; top: 12px; }
.quiz-side .card-title { margin-bottom: 8px; font-size: 15px; }
.side-progress { font-size: 13px; color: var(--muted); margin-bottom: 12px; }
.grid { display: flex; flex-wrap: wrap; gap: 6px; }
.grid button {
  width: 36px; height: 32px; border: 1px solid var(--border); background: #fff; border-radius: 6px;
  cursor: pointer; font-size: 13px; color: var(--text); font-variant-numeric: tabular-nums;
}
.grid .grid-group { width: 100%; font-size: 12px; color: var(--muted); margin: 7px 0 2px; }
.grid .grid-group:first-child { margin-top: 0; }
.grid button.done { background: var(--primary); color: #fff; border-color: var(--primary); }
.grid button.cur { outline: 2px solid var(--primary-dark); }
.grid button.multi-done { background: #BA7517; border-color: #BA7517; color: #fff; }

/* 窄屏（手机）：答题卡收纳为可折叠面板，放题目下方 */
@media (max-width: 820px) {
  .quiz-body { grid-template-columns: 1fr; }
  .quiz-side { position: static; order: 2; }
  .quiz-main { order: 1; }
  .quiz-side .card-title { cursor: pointer; display: flex; justify-content: space-between; align-items: center; }
  .quiz-side .card-title::after { content: '收起 ▾'; font-size: 12px; color: var(--muted); font-weight: 400; }
  .quiz-side.collapsed .card-title::after { content: '展开 ▴'; }
  .quiz-side.collapsed .grid, .quiz-side.collapsed .side-progress { display: none; }
  .stem { font-size: 18px; }
  .opt { font-size: 16px; padding: 14px 16px; }
}

/* 结算页 */
.result-hero { text-align: center; padding: 22px 0 8px; }
.score-num { font-size: 52px; font-weight: 700; color: var(--primary-dark); font-variant-numeric: tabular-nums; }
.score-unit { font-size: 15px; color: var(--muted); }
.result-sub { color: var(--muted); font-size: 14px; margin-top: 6px; }
.stat-row { display: flex; gap: 10px; margin: 16px 0 4px; }
.stat { flex: 1; text-align: center; background: var(--bg); border-radius: 8px; padding: 10px 4px; }
.stat b { display: block; font-size: 18px; color: var(--primary-dark); }
.stat span { font-size: 12px; color: var(--muted); }

.rv-item { padding: 14px 0; border-bottom: 1px solid var(--border); font-size: 14px; }
.rv-item:last-child { border-bottom: none; }
.rv-tag { font-size: 12px; margin-bottom: 4px; }
.rv-tag .r { color: var(--success); font-weight: 600; }
.rv-tag .w { color: var(--danger); font-weight: 600; }
.rv-stem { font-weight: 600; margin-bottom: 8px; white-space: pre-wrap; }
.rv-opt { padding: 3px 0; }
.rv-opt.correct { color: var(--success); font-weight: 600; }
.rv-opt.chosen-wrong { color: var(--danger); }
.rv-exp { margin-top: 8px; background: var(--bg); border-radius: 6px; padding: 9px 12px; font-size: 13px; color: #444; }

/* 管理后台 */
.tabs { display: flex; gap: 4px; border-bottom: 2px solid var(--border); margin-bottom: 16px; flex-wrap: wrap; }
.tabs button { border: none; background: none; padding: 10px 16px; font-size: 15px; cursor: pointer; color: var(--muted); font-family: inherit; border-bottom: 2px solid transparent; margin-bottom: -2px; }
.tabs button.active { color: var(--primary-dark); font-weight: 600; border-bottom-color: var(--primary); }

table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { color: var(--muted); font-weight: 600; background: var(--bg); white-space: nowrap; }
tr:hover td { background: #FAFBFC; }
.t-stem { max-width: 320px; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }

.filter-bar { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; align-items: center; }
.filter-bar select, .filter-bar input { padding: 7px 10px; border: 1px solid var(--border); border-radius: 6px; font-size: 13.5px; font-family: inherit; }
.filter-bar input { width: 180px; }

.modal-mask { position: fixed; inset: 0; background: rgba(20,30,40,.45); display: flex; align-items: flex-start; justify-content: center; overflow: auto; z-index: 50; padding: 30px 14px; }
.modal { background: #fff; border-radius: 12px; width: 100%; max-width: 560px; padding: 22px; }
.modal h3 { font-size: 16px; margin-bottom: 14px; color: var(--primary-dark); }
.modal .actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 16px; }
textarea { resize: vertical; }

.pager { display: flex; gap: 8px; align-items: center; justify-content: flex-end; margin-top: 12px; font-size: 13px; color: var(--muted); }
.stats-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.stats-grid .stat { background: #fff; border: 1px solid var(--border); }
.status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
.status-dot.run { background: var(--success); }
.status-dot.end { background: #999; }
.status-dot.created { background: #EF9F27; }

.dialog-mask { position: fixed; inset: 0; background: rgba(20,30,40,.45); display: flex; align-items: center; justify-content: center; z-index: 60; }
.dialog { background: #fff; border-radius: 12px; padding: 24px; max-width: 400px; width: 90%; text-align: center; }
.dialog p { margin-bottom: 18px; font-size: 15px; }
.dialog .actions { display: flex; gap: 10px; }
.dialog .actions .btn { flex: 1; }

@media (max-width: 480px) {
  .page { padding: 12px 10px 32px; }
  .card { padding: 14px; }
  .score-num { font-size: 44px; }
  .filter-bar input { width: 120px; }
}
`;
const JS_PLAYER = `/* 竞赛端逻辑：登录 → 场次 → 答题（总时长倒计时）→ 交卷判卷 → 结算 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function api(method, url, body) {
    return fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; }); });
  }
  function show(id) {
    ['scr-login', 'scr-exams', 'scr-quiz', 'scr-result', 'scr-wait'].forEach(function (s) { $(s).classList.add('hidden'); });
    $(id).classList.remove('hidden');
    document.body.classList.toggle('quiz-mode', id === 'scr-quiz');
    window.scrollTo(0, 0);
  }

  /* ---------- 登录 ---------- */
  var sendTimer = null;
  $('btn-send').onclick = function () {
    var phone = $('in-phone').value.trim();
    if (!/^1\\d{10}$/.test(phone)) { $('login-err').textContent = '请先输入正确的手机号'; return; }
    $('login-err').textContent = '';
    $('btn-send').disabled = true;
    api('POST', '/api/sms/send', { phone: phone }).then(function (r) {
      if (!r.ok) { $('login-err').textContent = r.data.error || '发送失败'; $('btn-send').disabled = false; return; }
      if (r.data.devCode) {
        $('sms-tip').innerHTML = '演示模式，验证码：<span class="devcode">' + r.data.devCode + '</span>（接入真实短信后自动隐藏）';
      } else { $('sms-tip').textContent = '验证码已发送，请注意查收'; }
      var left = 60;
      $('btn-send').textContent = left + 's后重发';
      sendTimer = setInterval(function () {
        left--;
        if (left <= 0) { clearInterval(sendTimer); $('btn-send').disabled = false; $('btn-send').textContent = '获取验证码'; }
        else { $('btn-send').textContent = left + 's后重发'; }
      }, 1000);
    });
  };

  $('btn-login').onclick = function () {
    var phone = $('in-phone').value.trim(), code = $('in-code').value.trim(), name = $('in-name').value.trim();
    if (!/^1\\d{10}$/.test(phone)) { $('login-err').textContent = '手机号格式不正确'; return; }
    if (!/^\\d{6}$/.test(code)) { $('login-err').textContent = '请输入6位验证码'; return; }
    $('btn-login').disabled = true;
    api('POST', '/api/login', { phone: phone, code: code, name: name }).then(function (r) {
      $('btn-login').disabled = false;
      if (!r.ok) { $('login-err').textContent = r.data.error || '登录失败'; return; }
      loadExams();
    });
  };

  $('btn-logout').onclick = function () { api('POST', '/api/logout').then(function () { location.reload(); }); };

  /* ---------- 场次列表 ---------- */
  var me = null;
  function loadExams() {
    api('GET', '/api/me').then(function (r) {
      if (!r.ok) { show('scr-login'); return; }
      me = r.data.user;
      $('user-hello').textContent = (me.name ? me.name + '，' : '') + '欢迎参加答题';
      return api('GET', '/api/exams');
    }).then(function (r) {
      if (!r) return;
      var list = r.data.exams || [];
      var html = '';
      if (!list.length) html = '<div style="text-align:center;color:#6B7280;padding:20px 0">暂无可参加的答题场次</div>';
      list.forEach(function (e) {
        var totalQ = e.single_count + e.multi_count + e.judge_count;
        var totalScore = e.single_count + e.multi_count * 2 + e.judge_count;
        var statusHtml = e.status === 'running' ? '<span class="badge badge-run">进行中</span>' : '<span class="badge badge-end">已结束</span>';
        var right = '';
        var timeInfo = '';
        if (e.start_time) {
          var st = new Date(String(e.start_time).replace(/-/g, '/')).getTime();
          var nowMs = Date.now();
          if (nowMs < st) {
            timeInfo = '<div class="meta" style="color:#0066CC">开始时间：' + e.start_time + '（未开始）</div>';
          } else {
            timeInfo = '<div class="meta" style="color:#1D9E75">开始时间：' + e.start_time + '</div>';
          }
        }
        if (e.myAttempt && e.myAttempt.submitted) {
          right = '<button class="btn btn-outline btn-sm" data-rv="' + e.myAttempt.id + '">查看记录</button>';
        } else if (e.status === 'running') {
          right = '<button class="btn btn-sm" data-go="' + e.id + '" data-st="' + (e.start_time || '') + '">进入答题</button>';
        }
        html += '<div class="exam-item"><div class="exam-info"><h3>' + statusHtml + e.title + '</h3>' +
          '<div class="meta">共 ' + totalQ + ' 题（单选' + e.single_count + '·多选' + e.multi_count + '·判断' + e.judge_count + '），满分 ' + totalScore + ' 分，限时 ' + e.duration_min + ' 分钟</div>' + timeInfo + '</div>' + right + '</div>';
      });
      $('exam-list').innerHTML = html;
      show('scr-exams');
      Array.prototype.forEach.call(document.querySelectorAll('[data-go]'), function (b) {
        b.onclick = function () {
          var st = b.getAttribute('data-st');
          if (st) {
            var stMs = new Date(st.replace(/-/g, '/')).getTime();
            if (Date.now() < stMs) {
              waitExam(b.getAttribute('data-go'), st);
              return;
            }
          }
          startExam(b.getAttribute('data-go'));
        };
      });
      Array.prototype.forEach.call(document.querySelectorAll('[data-rv]'), function (b) {
        b.onclick = function () { loadResult(b.getAttribute('data-rv')); };
      });
    });
  }

  /* ---------- 答题 ---------- */
  var quiz = null;        // {attemptId, questions, durationSec}
  var answers = [];       // answers[idx] = [显示选项下标...]
  var cur = 0;
  var remainSec = 0;
  var tick = null;
  var autoSaveTimer = null;
  var switchCount = 0;

  function startExam(examId) {
    api('POST', '/api/exams/' + examId + '/start').then(function (r) {
      if (!r.ok) {
        if (r.data && r.data.result) { renderResult(); }
        else { alert(r.data.error || '进入失败'); }
        return;
      }
      quiz = r.data;
      answers = quiz.questions.map(function (q) { return q.type === 'multi' ? [] : null; });
      if (quiz.resume) {
        try {
          var saved = JSON.parse(sessionStorage.getItem('draft-' + quiz.attemptId) || '[]');
          saved.forEach(function (s, i) { if (i < answers.length && Array.isArray(s)) answers[i] = s; });
        } catch (e) {}
      }
      cur = 0;
      switchCount = 0;
      remainSec = quiz.durationSec;
      show('scr-quiz');
      renderQ();
      renderGrid();
      clearInterval(tick);
      tick = setInterval(onTick, 1000);
      saveDraft();
    });
  }

  function onTick() {
    remainSec--;
    var t = $('q-timer');
    var mm = Math.floor(Math.max(0, remainSec) / 60), ss = Math.max(0, remainSec) % 60;
    t.textContent = (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
    if (remainSec <= 300) t.classList.add('warn');
    if (remainSec <= 0) {
      clearInterval(tick);
      doSubmit(true);
      return;
    }
    if (remainSec % 10 === 0) saveDraft();
  }

  var TYPE_NAME = { single: '单选题', multi: '多选题', judge: '判断题' };
  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

  function renderQ() {
    var q = quiz.questions[cur];
    $('q-progress').textContent = '第 ' + (cur + 1) + ' / ' + quiz.questions.length + ' 题';
    $('q-bar').style.width = ((cur + 1) / quiz.questions.length * 100) + '%';
    var tEl = $('q-type');
    tEl.textContent = TYPE_NAME[q.type] + (q.type === 'multi' ? '（多选）' : '');
    tEl.className = 'q-type ' + q.type;
    $('q-pts').textContent = q.points + ' 分' + (q.type === 'multi' ? '，全部选对才得分' : '');
    $('q-stem').textContent = q.stem;
    var sel = answers[cur] || [];
    var html = '';
    q.options.forEach(function (o, i) {
      var on = sel.indexOf(i) >= 0;
      html += '<div class="opt ' + (q.type === 'multi' ? 'multi' : '') + (on ? ' selected' : '') + '" data-i="' + i + '">' +
        '<span class="mark">' + (on ? '✓' : LETTERS[i]) + '</span><span>' + escapeHtml(o) + '</span></div>';
    });
    $('q-opts').innerHTML = html;
    Array.prototype.forEach.call($('q-opts').children, function (el) {
      el.onclick = function () { pick(Number(el.getAttribute('data-i'))); };
    });
    $('btn-prev').disabled = cur === 0;
    $('btn-next').textContent = cur === quiz.questions.length - 1 ? '已是最后一题' : '下一题';
    $('btn-next').disabled = cur === quiz.questions.length - 1;
    renderGrid();
  }

  function pick(i) {
    var q = quiz.questions[cur];
    if (q.type === 'multi') {
      if (answers[cur] === null || !Array.isArray(answers[cur])) answers[cur] = [];
      var at = answers[cur].indexOf(i);
      if (at >= 0) answers[cur].splice(at, 1); else answers[cur].push(i);
    } else {
      answers[cur] = [i];
    }
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(saveDraft, 800);
    renderQ();
  }

  function renderGrid() {
    // 按题型分组：单选 → 多选 → 判断
    var groups = [], lastType = null, answered = 0;
    quiz.questions.forEach(function (q, i) {
      if (q.type !== lastType) { lastType = q.type; groups.push({ type: q.type, start: i }); }
      if (Array.isArray(answers[i]) && answers[i].length > 0) answered++;
    });
    groups.forEach(function (g) {
      for (var k = quiz.questions.length - 1; k >= 0; k--) {
        if (quiz.questions[k].type === g.type) { g.end = k + 1; break; }
      }
    });
    var html = '';
    var pending = groups.slice();
    quiz.questions.forEach(function (q, i) {
      if (pending.length && i === pending[0].start) {
        var g = pending.shift();
        html += '<div class="grid-group">' + TYPE_NAME[g.type] + '（第 ' + (g.start + 1) + '–' + g.end + ' 题）</div>';
      }
      var done = Array.isArray(answers[i]) && answers[i].length > 0;
      var cls = (done ? (q.type === 'multi' ? 'multi-done' : 'done') : '') + (i === cur ? ' cur' : '');
      html += '<button class="' + cls.trim() + '" data-j="' + i + '">' + (i + 1) + '</button>';
    });
    $('q-grid').innerHTML = html;
    $('q-side-progress').textContent = '已答 ' + answered + ' / ' + quiz.questions.length + '，未答 ' + (quiz.questions.length - answered);
    Array.prototype.forEach.call($('q-grid').children, function (b) {
      if (b.classList.contains('grid-group')) return;
      b.onclick = function () { cur = Number(b.getAttribute('data-j')); renderQ(); };
    });
  }

  // 手机端答题卡折叠
  (function () {
    var side = document.querySelector('.quiz-side');
    if (side) {
      side.querySelector('.card-title').onclick = function () { side.classList.toggle('collapsed'); };
    }
  })();

  $('btn-prev').onclick = function () { if (cur > 0) { cur--; renderQ(); } };
  $('btn-next').onclick = function () { if (cur < quiz.questions.length - 1) { cur++; renderQ(); } };

  function saveDraft() {
    if (!quiz) return;
    try { sessionStorage.setItem('draft-' + quiz.attemptId, JSON.stringify(answers)); } catch (e) {}
    api('POST', '/api/attempts/' + quiz.attemptId + '/save', { answers: answers, switchCount: switchCount });
  }

  function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  $('btn-submit').onclick = function () {
    var unanswered = 0;
    answers.forEach(function (a) { if (!Array.isArray(a) || a.length === 0) unanswered++; });
    var msg = unanswered > 0 ? '还有 ' + unanswered + ' 题未作答，确定交卷吗？' : '确定交卷吗？交卷后将立即判分。';
    if (!confirm(msg)) return;
    doSubmit(false);
  };

  function doSubmit(auto) {
    if (!quiz) return;
    clearInterval(tick);
    if (auto) saveDraft();
    api('POST', '/api/attempts/' + quiz.attemptId + '/submit', { answers: answers, switchCount: switchCount }).then(function (r) {
      if (!r.ok && !r.data.result) { $('quiz-err').textContent = r.data.error || '交卷失败，请重试'; return; }
      renderResult();
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && quiz && $('scr-quiz').classList.contains('hidden') === false) {
      switchCount++;
      try { localStorage.setItem('sw-' + quiz.attemptId, String(switchCount)); } catch (e) {}
    }
  });
  window.addEventListener('beforeunload', function (e) {
    if (quiz && !$('scr-quiz').classList.contains('hidden')) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ---------- 结算 ---------- */
  function loadResult(attemptId) {
    api('GET', '/api/attempts/' + attemptId + '/result').then(function (r) {
      if (!r.ok) { alert(r.data.error || '加载失败'); return; }
      renderResult();
    });
  }

  function renderResult(result, sw) {
    quiz = null; answers = []; clearInterval(tick);
    show('scr-result');
  }

  $('btn-back').onclick = function () { loadExams(); };

  /* ---------- 考前等待 ---------- */
  var waitTimer = null;
  var waitExamId = null;
  function waitExam(examId, startTime) {
    show('scr-wait');
    updateWait(examId, startTime);
    clearInterval(waitTimer);
    waitTimer = setInterval(function () { updateWait(examId, startTime); }, 1000);
  }
  function updateWait(examId, startTime) {
    var st = new Date(String(startTime).replace(/-/g, '/')).getTime();
    var nowMs = Date.now();
    if (nowMs >= st) {
      clearInterval(waitTimer);
      startExam(examId);
      return;
    }
    var diff = Math.max(0, Math.floor((st - nowMs) / 1000));
    var dd = Math.floor(diff / 86400);
    var hh = Math.floor((diff % 86400) / 3600);
    var mm = Math.floor((diff % 3600) / 60);
    var ss = diff % 60;
    var txt = (dd > 0 ? (dd < 10 ? '0' : '') + dd + ':' : '') +
      (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
    $('wait-countdown').textContent = txt;
    $('wait-title').textContent = '考试即将开始';
    $('wait-tip').textContent = '开始时间：' + startTime + '，请耐心等待，时间到后自动进入答题';
  }
  $('btn-wait-back').onclick = function () { clearInterval(waitTimer); loadExams(); };

  api('GET', '/api/me').then(function (r) { if (r.ok) loadExams(); });
})();
`;
const JS_ADMIN = `/* 管理后台逻辑 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function api(method, url, body) {
    return fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; }); });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  /* ---------- 登录 ---------- */
  $('a-btn-login').onclick = function () {
    api('POST', '/api/admin/login', { password: $('a-pass').value }).then(function (r) {
      if (!r.ok) { $('a-err').textContent = r.data.error || '登录失败'; return; }
      $('a-login').classList.add('hidden'); $('a-main').classList.remove('hidden');
      loadAll();
    });
  };
  $('a-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('a-btn-login').click(); });

  /* ---------- 页签 ---------- */
  var tabs = ['stats', 'questions', 'exams', 'account'];
  Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
    b.onclick = function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      tabs.forEach(function (t) { $('tab-' + t).classList.add('hidden'); });
      $('tab-' + b.getAttribute('data-tab')).classList.remove('hidden');
      if (b.getAttribute('data-tab') === 'stats') loadStats();
      if (b.getAttribute('data-tab') === 'exams') loadExams();
    };
  });

  function loadAll() { loadStats(); loadQuestions(); loadExams(); }

  /* ---------- 总览 ---------- */
  var CAT_NAME = { lyg_policy: '连云港政策', ai_office: 'AI办公科普', ai_general: '通用AI常识', other: '其他' };
  var TYPE_NAME = { single: '单选', multi: '多选', judge: '判断' };
  var DIFF_NAME = { 1: '基础', 2: '进阶', 3: '挑战' };
  function loadStats() {
    api('GET', '/api/admin/stats').then(function (r) {
      if (!r.ok) return;
      var d = r.data;
      var byType = {}; (d.byType || []).forEach(function (x) { byType[x.type] = x.c; });
      var byCat = {}; (d.byCat || []).forEach(function (x) { byCat[x.category] = x.c; });
      var byDiff = {}; (d.byDiff || []).forEach(function (x) { byDiff[x.difficulty] = x.c; });
      var html = stat('题库总量', d.total) +
        stat('单选题', byType.single || 0) + stat('多选题', byType.multi || 0) + stat('判断题', byType.judge || 0) +
        stat('连云港政策', byCat.lyg_policy || 0) + stat('AI办公科普', byCat.ai_office || 0) + stat('通用AI常识', byCat.ai_general || 0) +
        stat('场次数', d.exams) + stat('已交卷人次', d.attempts) + stat('参与用户', d.users);
      $('stats-grid').innerHTML = html;
      function stat(k, v) { return '<div class="stat"><b>' + v + '</b><span>' + k + '</span></div>'; }
    });
  }

  /* ---------- 题库管理 ---------- */
  var qPage = 1, qTotal = 0, qPageSize = 20;
  function loadQuestions() {
    var qs = '?page=' + qPage + '&pageSize=' + qPageSize +
      ($('f-type').value ? '&type=' + $('f-type').value : '') +
      ($('f-cat').value ? '&category=' + $('f-cat').value : '') +
      ($('f-diff').value ? '&difficulty=' + $('f-diff').value : '') +
      ($('f-kw').value.trim() ? '&q=' + encodeURIComponent($('f-kw').value.trim()) : '');
    api('GET', '/api/admin/questions' + qs).then(function (r) {
      if (!r.ok) return;
      qTotal = r.data.total;
      var pages = Math.max(1, Math.ceil(qTotal / qPageSize));
      if (qPage > pages) qPage = pages;
      $('q-total').textContent = '共 ' + qTotal + ' 题';
      $('q-page').textContent = qPage + ' / ' + pages;
      var html = '';
      (r.data.list || []).forEach(function (q) {
        html += '<tr><td>' + q.id + '</td><td>' + TYPE_NAME[q.type] + '</td><td>' + (CAT_NAME[q.category] || q.category) +
          '</td><td>' + DIFF_NAME[q.difficulty] + '</td><td class="t-stem">' + esc(q.stem) + '</td>' +
          '<td style="white-space:nowrap"><button class="btn btn-outline btn-sm" data-edit="' + q.id + '">编辑</button> ' +
          '<button class="btn btn-danger btn-sm" data-del="' + q.id + '">删除</button></td></tr>';
      });
      $('q-table').querySelector('tbody').innerHTML = html || '<tr><td colspan="6" style="text-align:center;color:#6B7280">暂无数据</td></tr>';
      bindQ();
    });
  }
  function bindQ() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-edit]'), function (b) {
      b.onclick = function () { openEdit(Number(b.getAttribute('data-edit'))); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-del]'), function (b) {
      b.onclick = function () {
        if (!confirm('确定删除该题吗？已交卷的成绩不受影响。')) return;
        api('DELETE', '/api/admin/questions/' + b.getAttribute('data-del')).then(loadQuestions);
      };
    });
  }
  $('f-search').onclick = function () { qPage = 1; loadQuestions(); };
  $('f-kw').addEventListener('keydown', function (e) { if (e.key === 'Enter') { qPage = 1; loadQuestions(); } });
  $('q-prev').onclick = function () { if (qPage > 1) { qPage--; loadQuestions(); } };
  $('q-next').onclick = function () { if (qPage < Math.ceil(qTotal / qPageSize)) { qPage++; loadQuestions(); } };

  /* 题目编辑弹窗 */
  var editingId = null;
  function optRow(text, checked) {
    var div = document.createElement('div');
    div.style.cssText = 'display:flex;gap:8px;margin-bottom:8px;align-items:center';
    div.innerHTML = '<input type="checkbox" style="width:16px;height:16px;flex:none"' + (checked ? ' checked' : '') + '>' +
      '<input type="text" class="opt-text" style="flex:1;padding:8px 10px;border:1px solid var(--border);border-radius:6px" value="' + esc(text) + '">' +
      '<button class="btn btn-outline btn-sm" style="flex:none">✕</button>';
    div.querySelector('button').onclick = function () {
      if ($('qm-opts').children.length <= 2) { alert('至少保留2个选项'); return; }
      div.remove();
    };
    return div;
  }
  function openAdd() {
    editingId = null; $('qm-title').textContent = '新增题目';
    $('qm-type').value = 'single'; $('qm-cat').value = 'ai_office'; $('qm-diff').value = '2';
    $('qm-stem').value = ''; $('qm-exp').value = ''; $('qm-err').textContent = '';
    $('qm-opts').innerHTML = '';
    ['选项A', '选项B', '选项C', '选项D'].forEach(function (t) { $('qm-opts').appendChild(optRow(t, false)); });
    $('q-modal').classList.remove('hidden');
  }
  function openEdit(id) {
    fetch('/api/admin/questions/' + id, { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (d) {
      var q = d.question;
      if (!q) { loadQuestions(); return; }
      editingId = id; $('qm-title').textContent = '编辑题目 #' + id;
      $('qm-type').value = q.type; $('qm-cat').value = ['lyg_policy', 'ai_office', 'ai_general', 'other'].indexOf(q.category) >= 0 ? q.category : 'other';
      $('qm-diff').value = String(q.difficulty);
      $('qm-stem').value = q.stem; $('qm-exp').value = q.explanation || '';
      $('qm-err').textContent = '';
      $('qm-opts').innerHTML = '';
      q.options.forEach(function (o, i) { $('qm-opts').appendChild(optRow(o, q.answer.indexOf(i) >= 0)); });
      $('q-modal').classList.remove('hidden');
    });
  }
  $('q-add').onclick = openAdd;
  $('qm-addopt').onclick = function () { $('qm-opts').appendChild(optRow('', false)); };
  $('qm-cancel').onclick = function () { $('q-modal').classList.add('hidden'); };
  $('qm-type').onchange = function () {
    if ($('qm-type').value === 'judge' && $('qm-opts').children.length !== 2) {
      $('qm-opts').innerHTML = '';
      $('qm-opts').appendChild(optRow('正确', false));
      $('qm-opts').appendChild(optRow('错误', false));
    }
  };
  $('qm-save').onclick = function () {
    var type = $('qm-type').value;
    var opts = [], answers = [];
    Array.prototype.forEach.call($('qm-opts').children, function (row, i) {
      var t = row.querySelector('.opt-text').value.trim();
      if (!t) return;
      opts.push(t);
      if (row.querySelector('input[type=checkbox]').checked) answers.push(opts.length - 1);
    });
    var body = {
      type: type, category: $('qm-cat').value, difficulty: Number($('qm-diff').value),
      stem: $('qm-stem').value, options: opts, answer: answers, explanation: $('qm-exp').value
    };
    var req = editingId ? api('PUT', '/api/admin/questions/' + editingId, body) : api('POST', '/api/admin/questions', body);
    req.then(function (r) {
      if (!r.ok) { $('qm-err').textContent = r.data.error || '保存失败'; return; }
      $('q-modal').classList.add('hidden');
      loadQuestions(); loadStats();
    });
  };

  /* 批量导入 */
  $('q-import').onclick = function () { $('im-text').value = ''; $('im-err').textContent = ''; $('im-modal').classList.remove('hidden'); };
  $('im-cancel').onclick = function () { $('im-modal').classList.add('hidden'); };
  $('im-go').onclick = function () {
    var list;
    try { list = JSON.parse($('im-text').value); } catch (e) { $('im-err').textContent = 'JSON 格式错误：' + e.message; return; }
    if (!Array.isArray(list)) { $('im-err').textContent = '顶层必须是数组'; return; }
    api('POST', '/api/admin/questions/import', { list: list }).then(function (r) {
      if (!r.ok) { $('im-err').textContent = r.data.error || '导入失败'; return; }
      alert('成功导入 ' + r.data.imported + ' 题' + (r.data.errors.length ? '，失败 ' + r.data.errors.length + ' 题：\\n' + r.data.errors.slice(0, 5).join('\\n') : ''));
      $('im-modal').classList.add('hidden');
      loadQuestions(); loadStats();
    });
  };

  /* ---------- 场次管理 ---------- */
  var STATUS = { created: '未开始', running: '进行中', ended: '已结束' };
  function loadExams() {
    api('GET', '/api/admin/exams').then(function (r) {
      if (!r.ok) return;
      var html = '';
      (r.data.exams || []).forEach(function (e) {
        var dot = e.status === 'running' ? 'run' : e.status === 'created' ? 'created' : 'end';
        var ops = '';
        if (e.status === 'created') ops = '<button class="btn btn-sm" data-start="' + e.id + '">开始</button> ';
        if (e.status === 'running') ops = '<button class="btn btn-danger btn-sm" data-end="' + e.id + '">结束</button> ';
        ops += '<button class="btn btn-outline btn-sm" data-res="' + e.id + '" data-rt="' + esc(e.title) + '">成绩</button> ' +
          '<a class="btn btn-outline btn-sm" href="/api/admin/exams/' + e.id + '/export" style="text-decoration:none">导出CSV</a>';
        var stTxt = e.start_time ? esc(e.start_time) : '-';
        html += '<tr><td>' + e.id + '</td><td>' + esc(e.title) + '</td>' +
          '<td>' + e.single_count + '单+' + e.multi_count + '多+' + e.judge_count + '判 / ' + e.duration_min + '分钟</td>' +
          '<td>' + stTxt + '</td>' +
          '<td><span class="status-dot ' + dot + '"></span>' + STATUS[e.status] + '</td>' +
          '<td>' + e.submitted + ' / ' + e.attempts + '</td><td>' + (e.avgScore == null ? '-' : e.avgScore) + '</td><td style="white-space:nowrap">' + ops + '</td></tr>';
      });
      $('e-table').querySelector('tbody').innerHTML = html || '<tr><td colspan="8" style="text-align:center;color:#6B7280">暂无场次</td></tr>';
      Array.prototype.forEach.call(document.querySelectorAll('[data-start]'), function (b) {
        b.onclick = function () {
          api('POST', '/api/admin/exams/' + b.getAttribute('data-start') + '/start').then(function (r) {
            if (!r.ok) { alert(r.data.error || '开始失败'); return; }
            loadExams();
          });
        };
      });
      Array.prototype.forEach.call(document.querySelectorAll('[data-end]'), function (b) {
        b.onclick = function () {
          if (!confirm('结束后选手将无法进入答题，确定？')) return;
          api('POST', '/api/admin/exams/' + b.getAttribute('data-end') + '/end').then(loadExams);
        };
      });
      Array.prototype.forEach.call(document.querySelectorAll('[data-res]'), function (b) {
        b.onclick = function () { loadResults(b.getAttribute('data-res'), b.getAttribute('data-rt')); };
      });
    });
  }
  function loadResults(id, title) {
    api('GET', '/api/admin/exams/' + id + '/results').then(function (r) {
      if (!r.ok) return;
      $('res-title').textContent = '成绩明细：' + title;
      var html = '';
      (r.data.list || []).forEach(function (a, i) {
        html += '<tr><td>' + (i + 1) + '</td><td>' + esc(a.name || '-') + '</td><td>' + esc(a.phone) + '</td><td><b>' + (a.score == null ? '未交卷' : a.score) + '</b></td><td>' + esc(a.submitted_at || '-') + '</td><td>' + a.switch_count + '</td></tr>';
      });
      $('res-table').querySelector('tbody').innerHTML = html || '<tr><td colspan="6" style="text-align:center;color:#6B7280">暂无参赛记录</td></tr>';
      $('res-card').classList.remove('hidden');
      $('res-card').scrollIntoView({ behavior: 'smooth' });
    });
  }
  $('e-create').onclick = function () {
    var body = {
      title: $('e-title').value.trim(),
      duration_min: Number($('e-dur').value),
      single_count: Number($('e-sc').value),
      multi_count: Number($('e-mc').value),
      judge_count: Number($('e-jc').value),
      start_time: $('e-start').value || null
    };
    api('POST', '/api/admin/exams', body).then(function (r) {
      if (!r.ok) { alert(r.data.error || '创建失败'); return; }
      $('e-title').value = '';
      $('e-start').value = '';
      loadExams();
    });
  };

  /* ---------- 修改密码 ---------- */
  $('p-save').onclick = function () {
    api('POST', '/api/admin/password', { old: $('p-old').value, next: $('p-new').value }).then(function (r) {
      if (!r.ok) { $('p-err').textContent = r.data.error || '修改失败'; return; }
      $('p-err').textContent = ''; $('p-old').value = ''; $('p-new').value = '';
      alert('密码已修改');
    });
  };

  api('GET', '/api/admin/stats').then(function (r) {
    if (r.ok) { $('a-login').classList.add('hidden'); $('a-main').classList.remove('hidden'); loadAll(); }
  });
})();
`;

const STATIC = {
  '/index.html': HTML_INDEX,
  '/': HTML_INDEX,
  '/admin': HTML_ADMIN,
  '/admin.html': HTML_ADMIN,
  '/style.css': CSS_STYLE,
  '/player.js': JS_PLAYER,
  '/admin.js': JS_ADMIN,
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// ====== 工具函数 ======
async function sha256(s) {
  const data = new TextEncoder().encode(s);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function genToken() {
  return crypto.getRandomValues(new Uint8Array(24)).join('');
}

function genCode() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
}

function now() { return Date.now(); }

function fmtTime(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

// ====== Cookie / Session ======
function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function currentPlayer(req, env) {
  const cookies = parseCookies(req.headers.get('cookie'));
  const t = cookies.sid;
  if (!t) return null;
  const raw = await env.QUIZ_KV.get('psess:' + t);
  if (!raw) return null;
  const s = JSON.parse(raw);
  if (s.expires < now()) { await env.QUIZ_KV.delete('psess:' + t); return null; }
  s.expires = now() + SESSION_TTL;
  await env.QUIZ_KV.put('psess:' + t, JSON.stringify(s));
  return s;
}

async function currentAdmin(req, env) {
  const cookies = parseCookies(req.headers.get('cookie'));
  const t = cookies.adminSid;
  if (!t) return false;
  const raw = await env.QUIZ_KV.get('asess:' + t);
  if (!raw) return false;
  const s = JSON.parse(raw);
  if (s.expires < now()) { await env.QUIZ_KV.delete('asess:' + t); return false; }
  s.expires = now() + SESSION_TTL;
  await env.QUIZ_KV.put('asess:' + t, JSON.stringify(s));
  return true;
}

function setCookie(name, val) {
  return name + '=' + val + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (SESSION_TTL / 1000);
}

function jsonResponse(code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  return new Response(body, { status: code, headers });
}

async function readBody(req) {
  try {
    const text = await req.text();
    return text ? JSON.parse(text) : {};
  } catch { return null; }
}

// ====== 题库 / 试卷 ======
async function pickQuestions(db, type, n) {
  const easy = Math.round(n * 0.35), hard = Math.round(n * 0.2);
  const buckets = [[1, easy], [2, n - easy - hard], [3, hard]];
  const picked = [];
  for (const [d, k] of buckets) {
    if (k <= 0) continue;
    const rows = (await db.prepare('SELECT * FROM questions WHERE type=? AND difficulty=? AND enabled=1').bind(type, d).all()).results;
    picked.push(...shuffle(rows).slice(0, k));
  }
  if (picked.length < n) {
    const have = new Set(picked.map(q => q.id));
    const rest = shuffle((await db.prepare('SELECT * FROM questions WHERE type=? AND enabled=1').bind(type).all()).results).filter(q => !have.has(q.id));
    picked.push(...rest.slice(0, n - picked.length));
  }
  return shuffle(picked).slice(0, n);
}

async function buildPaper(db, exam) {
  const items = [];
  const plan = [['single', exam.single_count], ['multi', exam.multi_count], ['judge', exam.judge_count]];
  for (const [type, n] of plan) {
    for (const q of await pickQuestions(db, type, n)) {
      const opts = JSON.parse(q.options);
      items.push({ qid: q.id, type, points: SCORE[type], perm: shuffle(opts.map((_, i) => i)) });
    }
  }
  return items;
}

async function paperForClient(db, attempt) {
  const paper = JSON.parse(attempt.paper);
  const draft = JSON.parse(attempt.draft || '[]');
  const questions = [];
  for (let idx = 0; idx < paper.length; idx++) {
    const item = paper[idx];
    const q = await db.prepare('SELECT id,type,category,difficulty,stem,options FROM questions WHERE id=?').bind(item.qid).first();
    const opts = JSON.parse(q.options);
    questions.push({
      idx, type: q.type, category: q.category, difficulty: q.difficulty,
      stem: q.stem, points: item.points,
      options: item.perm.map(i => opts[i])
    });
  }
  return {
    attemptId: attempt.id,
    examId: attempt.exam_id,
    durationSec: Math.max(0, Math.round((attempt.deadline - Math.max(now(), attempt.started_at)) / 1000)),
    resume: !!attempt.draft && draft.length > 0,
    questions
  };
}

async function grade(db, attempt, answers) {
  const paper = JSON.parse(attempt.paper);
  const detail = [];
  let score = 0, correctCount = 0;
  for (let idx = 0; idx < paper.length; idx++) {
    const item = paper[idx];
    const q = await db.prepare('SELECT * FROM questions WHERE id=?').bind(item.qid).first();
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
  }
  return { score, correctCount, total: paper.length, detail };
}

async function saveResult(db, attempt, result, submittedAt) {
  await db.prepare('UPDATE attempts SET submitted_at=?, score=?, detail=?, draft=? WHERE id=?')
    .bind(fmtTime(submittedAt), result.score, JSON.stringify(result), '[]', attempt.id).run();
}

// ====== 静态文件服务 ======
function serveStatic(pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/admin') rel = '/admin.html';
  const content = STATIC[rel];
  if (!content) {
    return new Response(HTML_INDEX, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });
  }
  const ext = rel.substring(rel.lastIndexOf('.'));
  return new Response(content, { status: 200, headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' } });
}

// ====== API 处理 ======
async function handleApi(req, env, u) {
  const p = u.pathname;
  const method = req.method;
  const db = env.DB;

  // ---------- 玩家：验证码与登录 ----------
  if (method === 'POST' && p === '/api/sms/send') {
    const b = await readBody(req);
    const phone = String(b && b.phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) return jsonResponse(400, { error: '手机号格式不正确' });
    const last = await db.prepare('SELECT * FROM sms_codes WHERE phone=? ORDER BY id DESC LIMIT 1').bind(phone).first();
    if (last) {
      const createdAt = new Date(last.created_at.replace(/-/g, '/')).getTime();
      if (now() - createdAt < SMS_RESEND_GAP) return jsonResponse(429, { error: '发送太频繁，请稍后再试' });
    }
    const code = genCode();
    await db.prepare('INSERT INTO sms_codes (phone, code, expires_at) VALUES (?,?,?)').bind(phone, code, now() + SMS_TTL).run();
    return jsonResponse(200, { ok: true, mock: true, devCode: code });
  }

  if (method === 'POST' && p === '/api/login') {
    const b = await readBody(req);
    const phone = String(b && b.phone || '').trim();
    const code = String(b && b.code || '').trim();
    const name = String(b && b.name || '').trim().slice(0, 30);
    if (!/^1\d{10}$/.test(phone)) return jsonResponse(400, { error: '手机号格式不正确' });
    const row = await db.prepare("SELECT * FROM sms_codes WHERE phone=? AND code=? AND used=0 AND expires_at > ? ORDER BY id DESC LIMIT 1").bind(phone, code, now()).first();
    if (!row) return jsonResponse(400, { error: '验证码错误或已过期' });
    await db.prepare('UPDATE sms_codes SET used=1 WHERE id=?').bind(row.id).run();
    let user = await db.prepare('SELECT * FROM users WHERE phone=?').bind(phone).first();
    if (!user) {
      await db.prepare('INSERT INTO users (phone, name) VALUES (?,?)').bind(phone, name || '').run();
      user = await db.prepare('SELECT * FROM users WHERE phone=?').bind(phone).first();
    } else if (name && user.name !== name) {
      await db.prepare('UPDATE users SET name=? WHERE id=?').bind(name, user.id).run();
      user.name = name;
    }
    const t = genToken();
    await env.QUIZ_KV.put('psess:' + t, JSON.stringify({ uid: user.id, expires: now() + SESSION_TTL }));
    return jsonResponse(200, { ok: true, user: { id: user.id, phone: user.phone, name: user.name } }, { 'Set-Cookie': setCookie('sid', t) });
  }

  if (method === 'POST' && p === '/api/logout') {
    const cookies = parseCookies(req.headers.get('cookie'));
    if (cookies.sid) await env.QUIZ_KV.delete('psess:' + cookies.sid);
    return jsonResponse(200, { ok: true }, { 'Set-Cookie': setCookie('sid', '') });
  }

  if (method === 'GET' && p === '/api/me') {
    const s = await currentPlayer(req, env);
    if (!s) return jsonResponse(401, { error: '未登录' });
    const u = await db.prepare('SELECT id, phone, name FROM users WHERE id=?').bind(s.uid).first();
    return jsonResponse(200, { user: u });
  }

  // ---------- 玩家：场次与答题 ----------
  if (method === 'GET' && p === '/api/exams') {
    const s = await currentPlayer(req, env);
    if (!s) return jsonResponse(401, { error: '未登录' });
    const exams = (await db.prepare("SELECT id, title, duration_min, single_count, multi_count, judge_count, status, start_time, started_at, ended_at FROM exams WHERE status IN ('running','ended') ORDER BY id DESC").all()).results;
    for (const e of exams) {
      const a = await db.prepare('SELECT id, submitted_at, score FROM attempts WHERE exam_id=? AND user_id=?').bind(e.id, s.uid).first();
      e.myAttempt = a ? { id: a.id, submitted: !!a.submitted_at, score: a.score } : null;
    }
    return jsonResponse(200, { exams });
  }

  let m;
  if (method === 'POST' && (m = p.match(/^\/api\/exams\/(\d+)\/start$/))) {
    const s = await currentPlayer(req, env);
    if (!s) return jsonResponse(401, { error: '未登录' });
    const exam = await db.prepare('SELECT * FROM exams WHERE id=?').bind(Number(m[1])).first();
    if (!exam) return jsonResponse(404, { error: '场次不存在' });
    if (exam.status !== 'running') return jsonResponse(400, { error: '该场次当前不在进行中' });
    let attempt = await db.prepare('SELECT * FROM attempts WHERE exam_id=? AND user_id=?').bind(exam.id, s.uid).first();
    if (attempt && attempt.submitted_at) {
      return jsonResponse(409, { error: '您已完成本场答题', result: JSON.parse(attempt.detail) });
    }
    if (!attempt) {
      const paper = await buildPaper(db, exam);
      if (paper.length === 0) return jsonResponse(500, { error: '题库题量不足，请联系管理员' });
      await db.prepare('INSERT INTO attempts (exam_id, user_id, paper, started_at, deadline) VALUES (?,?,?,?,?)')
        .bind(exam.id, s.uid, JSON.stringify(paper), now(), now() + exam.duration_min * 60 * 1000).run();
      attempt = await db.prepare('SELECT * FROM attempts WHERE exam_id=? AND user_id=?').bind(exam.id, s.uid).first();
    } else if (now() > attempt.deadline + SUBMIT_GRACE) {
      const result = await grade(db, attempt, JSON.parse(attempt.draft || '[]'));
      await saveResult(db, attempt, result, now());
      return jsonResponse(409, { error: '答题时间已结束，系统已自动交卷', result });
    }
    return jsonResponse(200, await paperForClient(db, attempt));
  }

  if (method === 'POST' && (m = p.match(/^\/api\/attempts\/(\d+)\/save$/))) {
    const s = await currentPlayer(req, env);
    if (!s) return jsonResponse(401, { error: '未登录' });
    const a = await db.prepare('SELECT * FROM attempts WHERE id=?').bind(Number(m[1])).first();
    if (!a || a.user_id !== s.uid) return jsonResponse(404, { error: '答卷不存在' });
    if (a.submitted_at) return jsonResponse(409, { error: '已交卷' });
    if (now() > a.deadline + SUBMIT_GRACE) return jsonResponse(409, { error: '已超时' });
    const b = await readBody(req);
    if (b && Array.isArray(b.answers)) await db.prepare('UPDATE attempts SET draft=?, switch_count=? WHERE id=?').bind(JSON.stringify(b.answers), Number(b.switchCount) || 0, a.id).run();
    return jsonResponse(200, { ok: true });
  }

  if (method === 'POST' && (m = p.match(/^\/api\/attempts\/(\d+)\/submit$/))) {
    const s = await currentPlayer(req, env);
    if (!s) return jsonResponse(401, { error: '未登录' });
    const a = await db.prepare('SELECT * FROM attempts WHERE id=?').bind(Number(m[1])).first();
    if (!a || a.user_id !== s.uid) return jsonResponse(404, { error: '答卷不存在' });
    if (a.submitted_at) return jsonResponse(200, { ok: true, already: true, result: JSON.parse(a.detail) });
    const b = (await readBody(req)) || {};
    let answers = Array.isArray(b.answers) ? b.answers : JSON.parse(a.draft || '[]');
    const switchCount = Number(b.switchCount) || a.switch_count || 0;
    if (now() > a.deadline + SUBMIT_GRACE) answers = JSON.parse(a.draft || '[]');
    const result = await grade(db, a, answers);
    await db.prepare('UPDATE attempts SET switch_count=? WHERE id=?').bind(switchCount, a.id).run();
    await saveResult(db, a, result, now());
    return jsonResponse(200, { ok: true, result });
  }

  if (method === 'GET' && (m = p.match(/^\/api\/attempts\/(\d+)\/result$/))) {
    const s = await currentPlayer(req, env);
    if (!s) return jsonResponse(401, { error: '未登录' });
    const a = await db.prepare('SELECT * FROM attempts WHERE id=?').bind(Number(m[1])).first();
    if (!a || a.user_id !== s.uid) return jsonResponse(404, { error: '答卷不存在' });
    if (!a.submitted_at) return jsonResponse(409, { error: '尚未交卷' });
    return jsonResponse(200, { result: JSON.parse(a.detail), switchCount: a.switch_count, submittedAt: a.submitted_at });
  }

  // ---------- 管理端 ----------
  if (method === 'POST' && p === '/api/admin/login') {
    const b = await readBody(req);
    const pass = String(b && b.password || '');
    const storedHash = await db.prepare("SELECT value FROM meta WHERE key='admin_pass_sha'").first();
    const passHash = await sha256(pass);
    if (!storedHash || storedHash.value !== passHash) return jsonResponse(401, { error: '密码错误' });
    const t = genToken();
    await env.QUIZ_KV.put('asess:' + t, JSON.stringify({ expires: now() + SESSION_TTL }));
    return jsonResponse(200, { ok: true }, { 'Set-Cookie': setCookie('adminSid', t) });
  }

  if (method === 'POST' && p === '/api/admin/password') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const b = await readBody(req);
    const storedHash = (await db.prepare("SELECT value FROM meta WHERE key='admin_pass_sha'").first());
    const storedVal = storedHash ? storedHash.value : null;
    if ((await sha256(String(b.old || ''))) !== storedVal) return jsonResponse(400, { error: '原密码错误' });
    if (!/^\S{6,32}$/.test(String(b.next || ''))) return jsonResponse(400, { error: '新密码需6-32位' });
    const newHash = await sha256(String(b.next));
    await db.prepare("INSERT INTO meta (key, value) VALUES ('admin_pass_sha', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(newHash).run();
    return jsonResponse(200, { ok: true });
  }

  if (method === 'GET' && p === '/api/admin/stats') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const total = (await db.prepare('SELECT COUNT(*) as c FROM questions WHERE enabled=1').first()).c;
    const byType = (await db.prepare('SELECT type, COUNT(*) as c FROM questions WHERE enabled=1 GROUP BY type').all()).results;
    const byCat = (await db.prepare('SELECT category, COUNT(*) as c FROM questions WHERE enabled=1 GROUP BY category').all()).results;
    const byDiff = (await db.prepare('SELECT difficulty, COUNT(*) as c FROM questions WHERE enabled=1 GROUP BY difficulty').all()).results;
    const exams = (await db.prepare('SELECT COUNT(*) as c FROM exams').first()).c;
    const attempts = (await db.prepare('SELECT COUNT(*) as c FROM attempts WHERE submitted_at IS NOT NULL').first()).c;
    const users = (await db.prepare('SELECT COUNT(*) as c FROM users').first()).c;
    return jsonResponse(200, { total, byType, byCat, byDiff, exams, attempts, users });
  }

  if (method === 'GET' && p === '/api/admin/questions') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const q = u.searchParams;
    const cond = ['enabled=1']; const args = [];
    if (q.get('type')) { cond.push('type=?'); args.push(q.get('type')); }
    if (q.get('category')) { cond.push('category=?'); args.push(q.get('category')); }
    if (q.get('difficulty')) { cond.push('difficulty=?'); args.push(q.get('difficulty')); }
    const kw = (q.get('q') || '').trim();
    if (kw) { cond.push('stem LIKE ?'); args.push('%' + kw + '%'); }
    const page = Math.max(1, parseInt(q.get('page') || '1'));
    const pageSize = Math.min(100, parseInt(q.get('pageSize') || '20'));
    const where = 'WHERE ' + cond.join(' AND ');
    const total = (await db.prepare('SELECT COUNT(*) as c FROM questions ' + where).bind(...args).first()).c;
    const rows = (await db.prepare('SELECT * FROM questions ' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?').bind(...args, pageSize, (page - 1) * pageSize).all()).results;
    return jsonResponse(200, { total, page, pageSize, list: rows.map(r => ({ ...r, options: JSON.parse(r.options), answer: JSON.parse(r.answer) })) });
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
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const row = await db.prepare('SELECT * FROM questions WHERE id=? AND enabled=1').bind(Number(m[1])).first();
    if (!row) return jsonResponse(404, { error: '题目不存在' });
    return jsonResponse(200, { question: { ...row, options: JSON.parse(row.options), answer: JSON.parse(row.answer) } });
  }

  if (method === 'POST' && p === '/api/admin/questions') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const b = await readBody(req);
    const err = validQuestion(b); if (err) return jsonResponse(400, { error: err });
    const r = await db.prepare('INSERT INTO questions (type, category, difficulty, stem, options, answer, explanation) VALUES (?,?,?,?,?,?,?)')
      .bind(b.type, String(b.category || 'other'), Number(b.difficulty), String(b.stem).trim(), JSON.stringify(b.options), JSON.stringify([...new Set(b.answer)].sort((x, y) => x - y)), String(b.explanation || '')).run();
    return jsonResponse(200, { ok: true, id: Number(r.meta.last_row_id) });
  }

  if (method === 'POST' && p === '/api/admin/questions/import') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const b = await readBody(req);
    const list = b && b.list;
    if (!Array.isArray(list) || list.length === 0) return jsonResponse(400, { error: '导入数据为空' });
    let ok = 0; const errors = [];
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      const err = validQuestion(q);
      if (err) { errors.push('第' + (i + 1) + '题：' + err); continue; }
      try {
        await db.prepare('INSERT INTO questions (type, category, difficulty, stem, options, answer, explanation) VALUES (?,?,?,?,?,?,?)')
          .bind(q.type, String(q.category || 'other'), Number(q.difficulty), String(q.stem).trim(), JSON.stringify(q.options), JSON.stringify([...new Set(q.answer)].sort((x, y) => x - y)), String(q.explanation || '')).run();
        ok++;
      } catch (e) { errors.push('第' + (i + 1) + '题：' + e.message); }
    }
    return jsonResponse(200, { ok: true, imported: ok, errors });
  }

  if (method === 'PUT' && (m = p.match(/^\/api\/admin\/questions\/(\d+)$/))) {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const row = await db.prepare('SELECT * FROM questions WHERE id=?').bind(Number(m[1])).first();
    if (!row) return jsonResponse(404, { error: '题目不存在' });
    const b = await readBody(req);
    const err = validQuestion(b); if (err) return jsonResponse(400, { error: err });
    await db.prepare('UPDATE questions SET type=?, category=?, difficulty=?, stem=?, options=?, answer=?, explanation=? WHERE id=?')
      .bind(b.type, String(b.category || 'other'), Number(b.difficulty), String(b.stem).trim(), JSON.stringify(b.options), JSON.stringify([...new Set(b.answer)].sort((x, y) => x - y)), String(b.explanation || ''), row.id).run();
    return jsonResponse(200, { ok: true });
  }

  if (method === 'DELETE' && (m = p.match(/^\/api\/admin\/questions\/(\d+)$/))) {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    await db.prepare('UPDATE questions SET enabled=0 WHERE id=?').bind(Number(m[1])).run();
    return jsonResponse(200, { ok: true });
  }

  if (method === 'GET' && p === '/api/admin/exams') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const rows = (await db.prepare('SELECT * FROM exams ORDER BY id DESC').all()).results;
    for (const e of rows) {
      const c = (await db.prepare('SELECT COUNT(*) as c FROM attempts WHERE exam_id=?').bind(e.id).first()).c;
      const done = (await db.prepare('SELECT COUNT(*) as c FROM attempts WHERE exam_id=? AND submitted_at IS NOT NULL').bind(e.id).first()).c;
      const avg = (await db.prepare('SELECT AVG(score) as a FROM attempts WHERE exam_id=? AND submitted_at IS NOT NULL').bind(e.id).first()).a;
      e.attempts = c; e.submitted = done; e.avgScore = avg == null ? null : Math.round(avg * 100) / 100;
    }
    return jsonResponse(200, { exams: rows });
  }

  if (method === 'POST' && p === '/api/admin/exams') {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const b = await readBody(req);
    const title = String(b && b.title || '').trim();
    const dur = parseInt(b && b.duration_min), sc = parseInt(b && b.single_count), mc = parseInt(b && b.multi_count), jc = parseInt(b && b.judge_count);
    const startTime = b && b.start_time ? String(b.start_time).trim() : null;
    if (!title) return jsonResponse(400, { error: '请填写场次名称' });
    if (!(dur >= 5 && dur <= 300)) return jsonResponse(400, { error: '时长需在5-300分钟之间' });
    if (!(sc >= 0 && mc >= 0 && jc >= 0) || sc + mc + jc < 1) return jsonResponse(400, { error: '题数配置不合法' });
    if (sc * 1 + mc * 2 + jc * 1 > 100) return jsonResponse(400, { error: '当前配置满分为 ' + (sc + mc * 2 + jc) + ' 分，超过100分' });
    await db.prepare('INSERT INTO exams (title, duration_min, single_count, multi_count, judge_count, start_time) VALUES (?,?,?,?,?,?)').bind(title, dur, sc, mc, jc, startTime).run();
    return jsonResponse(200, { ok: true });
  }

  if (method === 'POST' && (m = p.match(/^\/api\/admin\/exams\/(\d+)\/(start|end)$/))) {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const exam = await db.prepare('SELECT * FROM exams WHERE id=?').bind(Number(m[1])).first();
    if (!exam) return jsonResponse(404, { error: '场次不存在' });
    if (m[2] === 'start') {
      const need = { single: exam.single_count, multi: exam.multi_count, judge: exam.judge_count };
      for (const [t, n] of Object.entries(need)) {
        const have = (await db.prepare('SELECT COUNT(*) as c FROM questions WHERE type=? AND enabled=1').bind(t).first()).c;
        if (have < n) return jsonResponse(400, { error: '题库' + (t === 'single' ? '单选' : t === 'multi' ? '多选' : '判断') + '题仅 ' + have + ' 题，不足 ' + n + ' 题' });
      }
      await db.prepare("UPDATE exams SET status='running', started_at=datetime('now','localtime'), ended_at=NULL WHERE id=?").bind(exam.id).run();
    } else {
      await db.prepare("UPDATE exams SET status='ended', ended_at=datetime('now','localtime') WHERE id=?").bind(exam.id).run();
    }
    return jsonResponse(200, { ok: true });
  }

  if (method === 'GET' && (m = p.match(/^\/api\/admin\/exams\/(\d+)\/results$/))) {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const rows = (await db.prepare('SELECT a.id, a.score, a.submitted_at, a.started_at, a.switch_count, u.phone, u.name FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.exam_id=? ORDER BY a.score DESC, a.submitted_at ASC').bind(Number(m[1])).all()).results;
    return jsonResponse(200, { list: rows });
  }

  if (method === 'GET' && (m = p.match(/^\/api\/admin\/exams\/(\d+)\/export$/))) {
    if (!(await currentAdmin(req, env))) return jsonResponse(401, { error: '未登录' });
    const exam = await db.prepare('SELECT * FROM exams WHERE id=?').bind(Number(m[1])).first();
    if (!exam) return jsonResponse(404, { error: '场次不存在' });
    const rows = (await db.prepare('SELECT u.name, u.phone, a.score, a.submitted_at, a.started_at, a.switch_count FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.exam_id=? AND a.submitted_at IS NOT NULL ORDER BY a.score DESC').bind(Number(m[1])).all()).results;
    const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = ['排名,姓名,手机号,得分,交卷时间,用时(秒),切屏次数'];
    rows.forEach((r, i) => {
      const sub = r.submitted_at;
      const subMs = typeof sub === 'number' ? sub : (sub ? new Date(String(sub).replace(/-/g, '/')).getTime() : null);
      const subStr = sub == null ? '' : (typeof sub === 'number' ? fmtTime(sub) : sub);
      const used = subMs != null ? Math.max(0, Math.round((subMs - r.started_at) / 1000)) : '';
      lines.push([i + 1, r.name || '', r.phone, r.score, subStr, used, r.switch_count].map(esc).join(','));
    });
    const csv = '\uFEFF' + lines.join('\r\n');
    return new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="results-' + m[1] + '.csv"' } });
  }

  return jsonResponse(404, { error: '接口不存在' });
}

// ====== 初始化数据库 ======
async function initDB(env) {
  const db = env.DB;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT UNIQUE NOT NULL, name TEXT DEFAULT \'\', created_at TEXT DEFAULT (datetime(\'now\',\'localtime\')))'),
    db.prepare('CREATE TABLE IF NOT EXISTS sms_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, code TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime(\'now\',\'localtime\')))'),
    db.prepare('CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL CHECK(type IN (\'single\',\'multi\',\'judge\')), category TEXT NOT NULL, difficulty INTEGER NOT NULL CHECK(difficulty IN (1,2,3)), stem TEXT NOT NULL, options TEXT NOT NULL, answer TEXT NOT NULL, explanation TEXT DEFAULT \'\', enabled INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime(\'now\',\'localtime\')))'),
    db.prepare('CREATE TABLE IF NOT EXISTS exams (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, duration_min INTEGER NOT NULL DEFAULT 60, single_count INTEGER NOT NULL DEFAULT 20, multi_count INTEGER NOT NULL DEFAULT 30, judge_count INTEGER NOT NULL DEFAULT 20, status TEXT NOT NULL DEFAULT \'created\' CHECK(status IN (\'created\',\'running\',\'ended\')), start_time TEXT, end_time TEXT, created_at TEXT DEFAULT (datetime(\'now\',\'localtime\')), started_at TEXT, ended_at TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, exam_id INTEGER NOT NULL, user_id INTEGER NOT NULL, paper TEXT NOT NULL, draft TEXT DEFAULT \'[]\', switch_count INTEGER DEFAULT 0, started_at INTEGER NOT NULL, deadline INTEGER NOT NULL, submitted_at TEXT, score REAL, detail TEXT, UNIQUE(exam_id, user_id))'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_questions_type ON questions(type, difficulty, enabled)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_attempts_exam ON attempts(exam_id)'),
  ]);
}

// ====== 主 fetch handler ======
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      await initDB(env);
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      return serveStatic(url.pathname);
    } catch (e) {
      console.error(e);
      return jsonResponse(500, { error: '服务器内部错误: ' + (e.message || String(e)) });
    }
  },
};
