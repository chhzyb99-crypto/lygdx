/* 竞赛端逻辑：登录 → 场次 → 答题（总时长倒计时）→ 交卷判卷 → 结算 */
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
    ['scr-login', 'scr-exams', 'scr-quiz', 'scr-result'].forEach(function (s) { $(s).classList.add('hidden'); });
    $(id).classList.remove('hidden');
    document.body.classList.toggle('quiz-mode', id === 'scr-quiz');
    window.scrollTo(0, 0);
  }

  /* ---------- 登录 ---------- */
  var sendTimer = null;
  $('btn-send').onclick = function () {
    var phone = $('in-phone').value.trim();
    if (!/^1\d{10}$/.test(phone)) { $('login-err').textContent = '请先输入正确的手机号'; return; }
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
    if (!/^1\d{10}$/.test(phone)) { $('login-err').textContent = '手机号格式不正确'; return; }
    if (!/^\d{6}$/.test(code)) { $('login-err').textContent = '请输入6位验证码'; return; }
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
        if (e.myAttempt && e.myAttempt.submitted) {
          right = '<div><span class="badge badge-score">' + e.myAttempt.score + '分</span><br><button class="btn btn-outline btn-sm" style="margin-top:8px" data-rv="' + e.myAttempt.id + '">查看成绩</button></div>';
        } else if (e.status === 'running') {
          right = '<button class="btn btn-sm" data-go="' + e.id + '">进入答题</button>';
        }
        html += '<div class="exam-item"><div class="exam-info"><h3>' + statusHtml + e.title + '</h3>' +
          '<div class="meta">共 ' + totalQ + ' 题（单选' + e.single_count + '·多选' + e.multi_count + '·判断' + e.judge_count + '），满分 ' + totalScore + ' 分，限时 ' + e.duration_min + ' 分钟</div></div>' + right + '</div>';
      });
      $('exam-list').innerHTML = html;
      show('scr-exams');
      Array.prototype.forEach.call(document.querySelectorAll('[data-go]'), function (b) {
        b.onclick = function () { startExam(b.getAttribute('data-go')); };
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
        if (r.data && r.data.result) { renderResult(r.data.result); }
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
    $('q-diff').textContent = q.difficulty === 1 ? '基础' : q.difficulty === 2 ? '进阶' : '挑战';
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
      renderResult(r.data.result);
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
      renderResult(r.data.result, r.data.switchCount);
    });
  }

  function renderResult(result, sw) {
    quiz = null; answers = []; clearInterval(tick);
    var d = result.detail || [];
    var correct = result.correctCount || 0;
    var total = result.total || d.length;
    $('r-score').textContent = result.score;
    $('r-sub').textContent = '共 ' + total + ' 题，答对 ' + correct + ' 题';
    $('r-correct').textContent = correct;
    $('r-wrong').textContent = total - correct;
    $('r-rate').textContent = total ? Math.round(correct / total * 100) + '%' : '0%';
    var swText = (sw == null ? 0 : sw);
    $('r-switch').textContent = swText > 3 ? '提示：本场答题切屏 ' + swText + ' 次，已记录' : '';
    var wrong = d.filter(function (x) { return !x.correct; });
    var html = '';
    if (!wrong.length) html = '<div style="text-align:center;color:#1D9E75;padding:14px 0">全部答对，太棒了！</div>';
    wrong.forEach(function (x) {
      var optsHtml = '';
      x.options.forEach(function (o, i) {
        var cls = '';
        if (x.answer.indexOf(i) >= 0) cls = 'correct';
        else if (x.selected.indexOf(i) >= 0) cls = 'chosen-wrong';
        optsHtml += '<div class="rv-opt ' + cls + '">' + LETTERS[i] + '. ' + escapeHtml(o) + '</div>';
      });
      html += '<div class="rv-item"><div class="rv-tag"><span class="w">答错</span> · ' + TYPE_NAME[x.type] + ' · ' + x.points + '分</div>' +
        '<div class="rv-stem">' + escapeHtml(x.stem) + '</div>' + optsHtml +
        (x.explanation ? '<div class="rv-exp">解析：' + escapeHtml(x.explanation) + '</div>' : '') + '</div>';
    });
    $('r-review').innerHTML = html;
    show('scr-result');
  }

  $('btn-back').onclick = function () { loadExams(); };

  api('GET', '/api/me').then(function (r) { if (r.ok) loadExams(); });
})();
