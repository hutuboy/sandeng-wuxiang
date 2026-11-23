/* =====================================================================
 * 三更灯 · ModelScope 线上增强 | ms-cloud.js
 * 本地 file:// 不注入开关：本文件只做隐藏按钮，不发任何请求。
 * 线上 Docker 后端注入 __SANDENG_CLOUD_ENABLED__ 后才启用云档 / 排行榜。
 * ===================================================================== */
(function (g) {
  'use strict';
  var ENABLED = g.__SANDENG_CLOUD_ENABLED__ === true;
  var BASE = g.__SANDENG_CLOUD_BASE__ || '/api/cloud';
  var SAVE_KEY = 'sandeng.save.v2';
  var meCache = null, mePromise = null, autoInFlight = null, backupInFlight = null;

  if (!ENABLED) {
    g.SANDENG_CLOUD = { enabled: false };
    return;
  }
  document.documentElement.classList.add('cloud-online');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* 两个输出区分工：#cloud-msg 放"备份/上传/失败"这类一次性回执，#cloud-out 只放榜单。
     以前共用一个 div，所以一提交成绩，榜单就被一句回执顶掉了 —— 面板改成"打开即见榜"之后
     这个冲突必须拆开，否则刷新榜单和回执会互相覆盖。 */
  function out(html) {
    var box = document.getElementById('cloud-out');
    if (box) box.innerHTML = html;
  }
  function msg(html) {
    var box = document.getElementById('cloud-msg');
    if (box) box.innerHTML = html;
  }
  function toast(msg) {
    if (g.SD && g.SD.UI && g.SD.UI.toast) g.SD.UI.toast(msg);
  }
  function markResult(msg, kind) {
    if (!g.SANDENG_APP || g.SANDENG_APP.screen !== 'result') return;
    var foot = document.getElementById('result-foot');
    if (!foot || foot.getAttribute('data-auto-' + kind) === '1') return;
    foot.setAttribute('data-auto-' + kind, '1');
    foot.textContent += '　|　' + msg;
  }
  function api(path, options) {
    var opt = options || {};
    opt.credentials = 'same-origin';
    if (opt.body && typeof opt.body !== 'string') opt.body = JSON.stringify(opt.body);
    if (opt.body) opt.headers = Object.assign({ 'Content-Type': 'application/json' }, opt.headers || {});
    return fetch(BASE + path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.ok) throw new Error(j.reason || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function me() {
    if (meCache) return Promise.resolve(meCache);
    if (mePromise) return mePromise;
    mePromise = api('/me').then(function (j) {
      meCache = j;
      return j;
    }).catch(function (e) {
      mePromise = null;
      throw e;
    });
    return mePromise;
  }
  function fail(e) {
    var text = (e && e.message) ? e.message : String(e || '未知错误');
    msg('<p class="cloud-err">云操作失败：' + esc(text) + '</p>');
    toast('云操作失败：' + text);
  }
  function snapshot() {
    var A = g.SANDENG_APP;
    if (!A || !A.game) return null;
    return {
      v: 2, session: A.session, game: A.game, selected: A.selected,
      tone: A.tone, ended: A.ended, act: A.act
    };
  }

  function bindActions() {
    var save = document.getElementById('cloud-do-save');
    var load = document.getElementById('cloud-do-load');
    var submit = document.getElementById('cloud-do-submit');
    if (save) save.onclick = saveCloud;
    if (load) load.onclick = loadCloud;
    if (submit) submit.onclick = submitScore;
  }

  function panel() {
    out('<p>正在确认侠名…</p>');
    me().then(function (j) {
      g.SD.UI.openModal('云档 · 排行榜',
        '<p class="cloud-id">侠名 <b>' + esc(j.name) + '</b><br />' +
        '<span>身份由服务端匿名 Cookie 自动生成，无需注册。清除 Cookie 会换一个新侠名。</span></p>' +
        '<div class="cloud-actions">' +
        '<button type="button" class="btn" id="cloud-do-save">备份当前进度</button>' +
        '<button type="button" class="btn" id="cloud-do-load">取回云端备份</button>' +
        '<button type="button" class="btn" id="cloud-do-submit">同步三夜成绩</button>' +
        '</div><div id="cloud-msg" class="cloud-msg"></div><div id="cloud-out" class="cloud-out"></div>' +
        '<p class="cloud-note">每夜结算自动备份云档，第三夜结算自动上传成绩；这里可手动覆盖或重传。排行榜默认打开初级榜，点上方的档位可切换 —— 四档各一张榜，每人每档只留最高总分，分数不跨档比。</p>');
      bindActions();
      boardTier = boardTier || 'basic';     /* 首次打开就落初级榜；同一次会话里记住上次看的档 */
      showBoard(boardTier);
    }).catch(fail);
  }

  function saveCloud() {
    var snap = snapshot();
    if (!snap) { msg('<p>还没有开局，先点灯再存档。</p>'); return; }
    msg('<p>正在上传存档…</p>');
    api('/save', { method: 'POST', body: { state: snap } }).then(function (j) {
      msg('<p class="cloud-ok">已存档第 ' + esc(snap.game.night) + ' 夜。<br />侠名：' + esc(j.name) +
        '<br /><span>同一浏览器再点「取回云端备份」即可续上。</span></p>');
      toast('云档已备份');
    }).catch(fail);
  }

  function loadCloud() {
    msg('<p>正在取回存档…</p>');
    api('/load').then(function (j) {
      if (!j.state) { msg('<p>云端还没有你的备份，可先备份一次。</p>'); return; }
      try { localStorage.setItem(SAVE_KEY, JSON.stringify(j.state)); } catch (e) { /* 隐私模式忽略 */ }
      var b = document.getElementById('btn-continue');
      if (b) { b.disabled = false; b.click(); }
      if (g.SD && g.SD.UI && g.SD.UI.closeModal) g.SD.UI.closeModal();
      toast('已取回云端备份 · ' + (j.name || '守夜人'));
    }).catch(fail);
  }

  /* 以「夜」为唯一键归并：重打同一夜只留最后一次结算。
     旧实现直接 `nights.slice(0,3)`，重打第一夜后前三条是 [1,1,2] —— 第三夜的成绩根本没上报，
     而 correct/total 却按重复记录算，两个口径互相对不上。 */
  function settledNights(session) {
    var byNight = {}, order = [];
    ((session && session.nights) || []).forEach(function (n) {
      if (!n || !n.night) return;
      if (byNight[n.night] === undefined) order.push(n.night);
      byNight[n.night] = n;
    });
    return order.sort(function (a, b) { return a - b; }).map(function (k) { return byNight[k]; });
  }
  /* 上榜门槛：三夜必须都走过（按夜号判，不能按记录条数判 —— 重打会让 2 夜凑够 3 条记录） */
  function nightsComplete(session) {
    var done = {};
    settledNights(session).forEach(function (n) { done[n.night] = 1; });
    return !!(done[1] && done[2] && done[3]);
  }
  function payloadFor(session) {
    var s = session || {};
    var all = settledNights(s);
    var nights = all.slice(0, 3);
    var third = nights[2] || {};
    var total = 0;
    all.forEach(function (n) { total += (n.score || 0); });
    return {
      correct: nights.filter(function (n) { return n && n.correct; }).length,
      total_score: total,
      lamps_left: third.lampsLeft || 0,
      seed: s.seed || '',
      difficulty: s.difficultyTier || 'basic',
      chain_count: third.chain || 0,
      nights: nights
    };
  }
  function submitPayload(payload) {
    return api('/submit', { method: 'POST', body: payload });
  }
  function submitScore() {
    var A = g.SANDENG_APP;
    var nights = settledNights(A && A.session);
    if (!nightsComplete(A && A.session)) {
      msg('<p>守满三夜才能上榜；当前只走了 ' + nights.length + ' 夜。</p>');
      return;
    }
    msg('<p>正在上传成绩…</p>');
    submitPayload(payloadFor(A.session)).then(function (j) {
      msg('<p class="cloud-ok">已上榜：<b>' + esc(j.name) + '</b>，累计 ' + esc(j.total_score) +
        ' 分。若再次上传更低分，榜单会保留你的最高分。</p>');
      toast('成绩已上榜');
      showBoard(j.difficulty || boardTier || 'basic');   /* 上传的是哪一档就翻到哪一档 */
    }).catch(fail);
  }

  /* 三夜通关后自动上传：同一局只自动上报一次；失败后允许再次进入结算页重试。
     去重标记写在 session 上并随主流程 save() 落盘，避免刷新页面重复上报。 */
  function autoSubmit(session) {
    var s = session || {};
    if (!nightsComplete(s)) return Promise.resolve(null);
    var all = settledNights(s);
    var third = all[2] || {};
    var sig = [s.seed || '', s.totalScore || 0, all.length,
               third.night || 0, third.score || 0, third.correct ? 1 : 0].join('|');
    if (s.__sdAutoSubmittedFor === sig) return Promise.resolve(null);
    if (autoInFlight && autoInFlight.sig === sig) return autoInFlight.promise;
    s.__sdAutoSubmittedFor = sig;
    var promise = submitPayload(payloadFor(s)).then(function (j) {
      markResult('成绩已自动上传 · ' + (j.name || '侠名'), 'score');
      toast('三夜成绩已自动上传 · ' + (j.name || '侠名'));
      return j;
    }).catch(function (e) {
      s.__sdAutoSubmittedFor = '';
      markResult('自动上传未成功，可点右上角云档重试', 'score');
      toast('自动上传未成功，可点「同步成绩」重试');
      return null;
    });
    autoInFlight = { sig: sig, promise: promise };
    return promise;
  }

  /* 每夜结算自动备份云档：与成绩上传分开走 /save，失败后允许下次结算重试。
     signature 含夜数与本夜结算分，刷新/重复进入同一结算页不会反复备份。 */
  function autoBackup(session, night) {
    var s = session || {};
    var snap = snapshot();
    if (!snap) return Promise.resolve(null);
    var n = night || (snap.game && snap.game.night) || 0;
    var nights = settledNights(s);
    var last = nights[nights.length - 1] || {};
    var sig = [s.seed || '', n, s.totalScore || 0, nights.length,
               last.score || 0, last.correct ? 1 : 0].join('|');
    if (s.__sdAutoBackupFor === sig) return Promise.resolve(null);
    if (backupInFlight && backupInFlight.sig === sig) return backupInFlight.promise;
    s.__sdAutoBackupFor = sig;
    var promise = api('/save', { method: 'POST', body: { state: snap } }).then(function (j) {
      markResult('云档已自动备份 · 第 ' + n + ' 夜', 'backup');
      return j;
    }).catch(function (e) {
      s.__sdAutoBackupFor = '';
      markResult('云档备份失败，可点云档手动备份', 'backup');
      return null;
    });
    backupInFlight = { sig: sig, promise: promise };
    return promise;
  }

  /* ---- 排行榜：四档分榜 ----
     以前所有人混在一张榜上：新手级 8 盏灯、高级 3 盏，得分里 `余灯×15` 与 `证据链×110`
     都跟档位强相关，同一份操作在新手级天然多拿分 —— 榜单实际在比「谁选的低档」。
     现在按档分榜（服务端只回 id），档位名仍走 SD.Difficulty.label()，不留第二份字典。 */
  var boardTier = null;
  function tierLabel(id) {
    var D = g.SD && g.SD.Difficulty;
    return (D && D.label) ? D.label(id) : String(id || '');
  }
  function showBoard(tier) {
    var want = (typeof tier === 'string' && tier) ? tier : boardTier;
    out('<p>正在读取排行榜…</p>');
    api('/leaderboard' + (want ? '?tier=' + encodeURIComponent(want) : '')).then(function (j) {
      boardTier = j.tier || 'basic';
      var tabs = (j.tiers || []).map(function (t) {
        return '<button type="button" class="cloud-tab' + (t.id === boardTier ? ' on' : '') +
          '" data-board-tier="' + esc(t.id) + '">' + esc(tierLabel(t.id)) +
          '<em>' + esc(t.count) + '</em></button>';
      }).join('');
      var head = '<div class="cloud-tabs">' + tabs + '</div>';
      var rows = j.rows || [];
      if (!rows.length) {
        out(head + '<p>「' + esc(tierLabel(boardTier)) + '」这一档还没有人。守满三夜，做第一个。</p>');
        return;
      }
      /* 分档口径写在面板页脚（静态那句），这里不再重复，只报本档人数 */
      var note = '<p class="cloud-note">本档 ' + esc(j.total || rows.length) + ' 人。</p>';
      var html = '<div class="cloud-table"><table><thead><tr><th>#</th><th>侠名</th><th>累计分</th><th>命中</th><th>余灯</th></tr></thead><tbody>';
      rows.forEach(function (r) {
        html += '<tr' + (r.me ? ' class="is-me"' : '') + '><td>' + esc(r.rank) + '</td><td>' + esc(r.name) +
          '</td><td>' + esc(r.total_score) + '</td><td>' + esc(r.correct) + '/3</td><td>' + esc(r.lamps_left) + '</td></tr>';
      });
      out(head + html + '</tbody></table></div>' + note);
    }).catch(fail);
  }

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var tab = t.closest('[data-board-tier]');
    if (tab) { showBoard(tab.getAttribute('data-board-tier')); return; }
    if (t.closest('#btn-cloud') || t.closest('#btn-cloud-game') || t.closest('#btn-cloud-finale')) panel();
  });

  g.SANDENG_CLOUD = {
    enabled: true, panel: panel, save: saveCloud, load: loadCloud,
    submit: submitScore, autoSubmit: autoSubmit, autoBackup: autoBackup,
    board: showBoard, me: me
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
