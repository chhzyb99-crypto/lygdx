/* 管理后台逻辑 */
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
      alert('成功导入 ' + r.data.imported + ' 题' + (r.data.errors.length ? '，失败 ' + r.data.errors.length + ' 题：\n' + r.data.errors.slice(0, 5).join('\n') : ''));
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
        var stTxt = e.start_time ? esc(String(e.start_time).replace('T', ' ')) : '-';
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
