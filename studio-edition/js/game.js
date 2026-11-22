/* =====================================================================
 * 三更灯 · 无相客栈  |  game.js
 * 纯状态机：结构化状态 / 动作接口 / 胜负判定 / 计分 / 存档快照
 * 不含任何 DOM，可在 Node 中直接驱动（自动试玩 Agent 与工程自检依赖此层）
 * ===================================================================== */
(function (g) {
  'use strict';
  var SD = (g.SD = g.SD || {});
  var C = SD.Core, Director = SD.Director, NPC = SD.NPC;

  function create(seed, night, opts) {
    opts = opts || {};
    var cs = Director.generate(seed == null ? 'SANDENG' : String(seed), night || 1, opts.tierId);
    /* 起始平均信任：决策与判定都不用，只给结算页估算「信任上界」。
       存进 cs 而不是运行时现算，是因为结算时 guests 的信任早已被问话改过。 */
    cs.trustBase = C.round(cs.guests.reduce(function (a, q) { return a + q.state.trust; }, 0) / cs.guests.length, 1);
    var game = {
      cs: cs,
      guests: C.deepClone(cs.guests),
      turn: 0,
      lamps: cs.lamps,
      lampsLeft: cs.lamps,
      calmTurns: 0,
      phase: 'playing',
      statements: [],
      decisions: [],
      log: [],
      ending: null,
      result: null,
      seed: String(seed == null ? 'SANDENG' : seed),
      night: night || 1,
      auto: !!opts.auto
    };
    /* 物证原文只在「柜上物证」条里看，不再灌进灯下对话（重复且占掉对话区） */
    return game;
  }

  function pushLog(game, type, text) {
    game.log.push({ turn: game.turn, type: type, text: text });
  }

  function guest(game, id) {
    for (var i = 0; i < game.guests.length; i++) if (game.guests[i].id === id) return game.guests[i];
    return null;
  }

  /* ---- 结构化动作接口：供 Agent / 外部工具枚举与调用 ---- */
  function listActions(game) {
    if (game.phase !== 'playing') return [];
    var out = [];
    game.guests.forEach(function (q) {
      if (q.flags.left) return;
      C.TOPICS.forEach(function (t) {
        C.TONES.forEach(function (tone) {
          out.push({ type: 'ASK', guestId: q.id, topic: t.id, tone: tone.id });
        });
      });
    });
    out.push({ type: 'LISTEN' });
    /* 对簿：一盏灯，三人同时就同一件物证开口（在座不足两人则无从对簿） */
    if (game.guests.filter(function (q) { return !q.flags.left; }).length >= 2) {
      C.TOPICS.forEach(function (t) { out.push({ type: 'CONFRONT', topic: t.id }); });
    }
    game.guests.forEach(function (q) { out.push({ type: 'ACCUSE', guestId: q.id }); });
    return out;
  }

  function belief(game) {
    var b = {}, raw = {};
    game.guests.forEach(function (q) { b[q.id] = 0; raw[q.id] = 0; });
    game.cs.clues.forEach(function (clue) {
      var seen = {};
      game.statements.forEach(function (s) {
        if (s.topic !== clue.topic) return;
        var k = s.guestId + '|' + s.topic;
        if (seen[k]) return;
        seen[k] = 1;
        if (s.value !== clue.expect) raw[s.guestId] += 1;
      });
    });
    // 逻辑层（P2）：满足当夜残卷式的人直接压倒「不符条数」。
    // 高级档里「三处全不符」的清白客条数最多，只数叉会把他当无相；
    // 这里让「式子筛出来的那一位」带走大头，与推演台同一口径。
    // 灯不够问全时，未问的格子按五五开枚举（logic.posterior），
    // 于是「嫌疑度」= 他在所有可能世界里符合残卷式的比例。
    var lg = (SD.Logic && game.cs.logic && game.cs.logic.expr) ? game.cs.logic : null;
    if (lg) {
      var post = SD.Logic.posterior(game.cs, game.statements, lg.expr);
      if (post) {
        var bonus = game.cs.clues.length + 1;
        game.guests.forEach(function (q) { raw[q.id] = post.share[q.id] * bonus; });
      }
    }
    /* 改口是行为破绽，不依赖任何数值：信息不足、或后验三人并列时，它比「五五开的后验」更硬。
       旧实现并列时 `>` 严格比较永远落在第一位客人身上（实测洗白局 206/423 指错，且系统性地指向 g0）。 */
    var drift = (SD.Logic && SD.Logic.driftOf) ? SD.Logic.driftOf(game.cs, game.statements) : [];
    if (drift.length === 1) raw[drift[0]] += 0.6;
    var total = 0;
    game.guests.forEach(function (q) { raw[q.id] += 0.12; total += raw[q.id]; });
    game.guests.forEach(function (q) { b[q.id] = C.round(raw[q.id] / total, 3); });
    return b;
  }

  function evidenceChain(game) {
    var n = 0;
    game.cs.clues.forEach(function (clue) {
      var seen = {};
      game.statements.forEach(function (s) {
        if (s.topic === clue.topic && !seen[s.guestId]) { seen[s.guestId] = 1; n++; }
      });
    });
    return n;
  }

  /* ---------------- 三夜会话记账 ----------------
   * 旧实现在 main.js 里直接 `session.nights.push(...)` + `session.totalScore += score`，
   * 结算屏点「重来这一夜」再结算一次，同一夜就被记两遍（实测第一夜 1060 分 → 重来再胜 → 2120）。
   * 连带三处崩：①三夜表出现 4 行（第一夜两次）；②评级按「记录条数」数命中，第二夜灯灭仍评「守夜人」；
   * ③云榜把两夜的上报成三夜。这里把记账下沉成纯函数，可被 Node 自检直接验证（T15）。
   */
  function settledNights(session) {
    var byNight = {}, order = [];
    ((session && session.nights) || []).forEach(function (n) {
      if (!n || !n.night) return;
      if (byNight[n.night] === undefined) order.push(n.night);
      byNight[n.night] = n;            /* 同一夜以最后一次结算为准 */
    });
    return order.sort(function (a, b) { return a - b; }).map(function (k) { return byNight[k]; });
  }
  /* totalScore / correctCount 都是派生值：每次重算而不是累加，重复记账从结构上不可能发生 */
  function syncSession(session) {
    if (!session) return [];
    var ns = settledNights(session), sum = 0;
    ns.forEach(function (n) { sum += (n.score || 0); });
    session.nights = ns;
    session.totalScore = sum;
    session.correctCount = ns.filter(function (n) { return !!n.correct; }).length;
    return ns;
  }
  /* 评级：按「已完成的夜」数命中，>=3 一律最高档。
     旧的三元链 `correct===3 ? … : ===1 ? … : 夜行人` 在 correct=4（重打可造出）时掉到最低档「夜行人」。 */
  function rankTitle(correct) {
    var c = correct || 0;
    if (c >= 3) return '守夜人';
    if (c === 2) return '掌灯人';
    if (c === 1) return '值夜人';
    return '夜行人';
  }

  function dispatch(game, action, opts) {
    opts = opts || {};
    if (game.phase !== 'playing') return { ok: false, error: '本夜已结束' };
    var result = { ok: true, events: [], decision: null };

    if (action.type === 'ACCUSE') return accuse(game, action.guestId);

    if (action.type === 'LISTEN') {
      game.turn++; game.lampsLeft--;
      game.calmTurns = 2;
      game.guests.forEach(function (q) {
        q.state.tension = C.clamp(q.state.tension - 20, 0, 100);
        q.state.trust = C.clamp(q.state.trust + 8, 0, 100);
        q.memory.push({ turn: game.turn, type: 'LISTEN', topic: null, npcAction: 'CALM', text: '掌柜添了一轮茶。' });
      });
      pushLog(game, 'system', '你添了一轮茶。灯影稳了些，众人紧绷的肩松下来，话也好问了。');
      result.events.push({ type: 'CALM', text: '全场张力 −20，信任 +8，接下来 2 次问话不会被打岔' });
      if (game.lampsLeft <= 0) conclude(game, 'lamps');
      return result;
    }

    /* ---- 对簿：一盏灯换「三人同时就同一件物证开口」----
     * 灯只有那么几盏，而式子常要吃「2 处 × 3 人 = 6 格」；只靠一对一地问，中/高级档永远问不全。
     * 对簿把「一盏灯换一格」变成「一盏灯换至多三格」，代价是：①话题由你选、问谁不由你选（可能补到已知的格）；
     * ②三人当众被摆上台面，疑心照涨 —— 高级档疑心阈值低，连对两场簿可能把无相逼走。
     * 每人仍各自走 NPC.decide / NPC.apply（行为可校验），只有语气固定为 'confront'。
     */
    if (action.type === 'CONFRONT') {
      var ct = C.topic(action.topic);
      if (!ct) return { ok: false, error: '非法的对簿话题' };
      if (game.lampsLeft <= 0) return { ok: false, error: '灯已燃尽' };
      var present = game.guests.filter(function (q) { return !q.flags.left; });
      if (present.length < 2) return { ok: false, error: '在座不足两人，无从对簿' };

      game.turn++; game.lampsLeft--;
      pushLog(game, 'ask', '【你】把「' + ct.label + '」的物证摊到桌上，请三位当众开口');
      var decided = [], got = [];
      present.forEach(function (q) {
        var act = { guestId: q.id, topic: action.topic, tone: 'confront' };
        var d = NPC.decide(game, act, {});
        NPC.apply(game, act, d);
        d.playerAction = { type: 'CONFRONT', topic: action.topic };
        game.decisions.push(d);
        decided.push(d);
        if (d.revealed) { d.revealed.byConfront = true; game.statements.push(d.revealed); got.push(d.revealed); }
        pushLog(game, 'npc', '【' + q.name + '·' + d.actionLabel + '】' + d.text);
      });
      if (game.calmTurns > 0) game.calmTurns--;

      result.decisions = decided;
      result.decision = decided.filter(function (d) { return d.revealed; })[0] || decided[0] || null;
      result.events.push({ type: 'CONFRONT', text: '当众对簿 · ' + ct.label, opened: got.length, asked: present.length });
      if (got.length) result.events.push({ type: 'STATEMENTS', data: got });
      decided.forEach(function (d) {
        result.events = result.events.concat(d.effects.map(function (e) { return { type: 'EFFECT', text: d.guestName + '：' + e }; }));
      });

      if (decided.some(function (d) { return d.chosen === 'FLEE'; })) {
        conclude(game, 'flee');
        result.events.push({ type: 'END', text: '无相趁夜遁走' });
      } else if (game.lampsLeft <= 0) {
        conclude(game, 'lamps');
      }
      return result;
    }

    if (action.type !== 'ASK') return { ok: false, error: '未知动作类型' };
    var q = guest(game, action.guestId);
    if (!q || q.flags.left) return { ok: false, error: '该客人已不在座' };
    if (!C.topic(action.topic) || !C.tone(action.tone)) return { ok: false, error: '非法的问话参数' };
    if (game.lampsLeft <= 0) return { ok: false, error: '灯已燃尽' };

    game.turn++; game.lampsLeft--;
    var decision = NPC.decide(game, action, { force: opts.forceNpcAction });
    if (game.calmTurns > 0) game.calmTurns--;
    decision.playerAction = { type: 'ASK', guestId: action.guestId, topic: action.topic, tone: action.tone };
    NPC.apply(game, action, decision);
    game.decisions.push(decision);

    if (decision.revealed) {
      game.statements.push(decision.revealed);
      result.events.push({ type: 'STATEMENT', data: decision.revealed });
    }
    result.decision = decision;
    result.events = result.events.concat(decision.effects.map(function (e) { return { type: 'EFFECT', text: e }; }));
    pushLog(game, 'ask', '【你】向 ' + q.name + ' ' + C.tone(action.tone).label + '「' + C.topic(action.topic).label + '」');
    pushLog(game, 'npc', '【' + q.name + '·' + decision.actionLabel + '】' + decision.text);

    if (decision.chosen === 'FLEE') {
      conclude(game, 'flee');
      result.events.push({ type: 'END', text: '无相趁夜遁走' });
    } else if (game.lampsLeft <= 0) {
      conclude(game, 'lamps');
    }
    return result;
  }

  /* ---- 复盘：结算页告诉玩家「你漏了什么、哪里自相矛盾、离最高结局差多少」 ----
   * 只读 game 已有数据，不改任何状态；纯展示用。
   */
  function buildReview(game) {
    var missed = [], contra = [];
    game.cs.clues.forEach(function (clue) {
      var seen = {};
      game.statements.forEach(function (s) { if (s.topic === clue.topic) seen[s.guestId] = s; });
      var miss = game.guests.filter(function (q) { return !seen[q.id] && !q.flags.left; });
      if (miss.length) {
        missed.push({
          clue: clue.title, topic: C.topic(clue.topic).label,
          guests: miss.map(function (q) { return q.name; })
        });
      }
      game.guests.forEach(function (q) {
        var s = seen[q.id];
        if (s && s.value !== clue.expect) {
          contra.push({ guest: q.name, topic: C.topic(clue.topic).label, said: s.value, expect: clue.expect });
        }
      });
    });

    var clueTopics = game.cs.clues.map(function (c) { return c.topic; });
    var wasted = (game.decisions || []).filter(function (d) {
      return d.playerAction && clueTopics.indexOf(d.playerAction.topic) < 0;
    }).length;

    var need = game.cs.clues.length * 2;                 // 最高结局门槛（与 accuse() 同一口径）
    var maxChain = game.cs.clues.length * game.guests.length;   // 理论上限：每条物证 × 每位客人
    var lampsAll = game.lamps;
    /* 对簿一盏灯最多换「在座人数」格，纯 ASK 一灯一格。
       旧口径按一灯一格判可达，会把高级档第三夜（3 盏灯 / 需 6 格）误报成「最高结局不可达」，
       但实际上两场对簿（2 盏灯）就能凑够 6 格 —— 展示层不该说死。 */
    var cellPerLamp = Math.max(1, Math.min(3, game.guests.length));
    var cellsOk = maxChain >= need && lampsAll * cellPerLamp >= need;
    /* 信任维度（v1.8.6 补上）：只算格数会把高级档判成「可达」，但凑够 6 格至少烧 2 盏灯，
       剩 1 盏添茶（全场 +8）最多把平均信任推到 起始+8 —— 实测上界 63.3 < 门槛 65。
       两个门槛抢同一种稀缺资源（灯），所以「可达」必须同时满足格数与信任。 */
    var minLampsForChain = Math.ceil(need / cellPerLamp);
    var spare = Math.max(0, lampsAll - minLampsForChain);
    /* 起始信任基线只在 create() 记一次（cs.trustBase）。v1.8.6 之前的存档没有这个字段，
       以前回落到写死的 45 —— 高档实际基线 52~56，于是老存档读进来会凭空报「信任不够、不可达」。
       老存档也猜不出真实基线（信任只会往下掉，用当前均值只会更悲观），所以宁可不评这一维：
       误报"可达"最多让人试一把，误报"不可达"是直接告诉玩家别费力气。 */
    var trustBase = (game.cs.trustBase != null) ? game.cs.trustBase : null;
    var trustBound = (trustBase == null) ? null : C.round(trustBase + 8 * spare, 1);
    var needTrust = (game.cs.difficulty && game.cs.difficulty.endingBestTrust) || 0;
    var trustKnown = trustBase != null;
    var trustOk = trustKnown ? (trustBound >= needTrust) : true;
    var reachable = cellsOk && trustOk;

    return {
      missed: missed, contradictions: contra, wastedAsks: wasted,
      lampsUsed: lampsAll - game.lampsLeft, lampsAll: lampsAll,
      need: need, maxChain: maxChain, reachable: reachable,
      cellsOk: cellsOk, trustOk: trustOk, trustKnown: trustKnown,
      minLampsForChain: minLampsForChain,
      trustBase: trustBase, trustBound: trustBound, needTrust: needTrust,
      bestEnding: '灯下留名'
    };
  }

  function accuse(game, guestId) {
    var q = guest(game, guestId);
    if (!q) return { ok: false, error: '指认对象不存在' };
    var correct = guestId === game.cs.impostorId;
    var chain = evidenceChain(game);
    var avgTrust = game.guests.reduce(function (a, x) { return a + x.state.trust; }, 0) / game.guests.length;
    var leftCount = game.guests.filter(function (x) { return x.flags.left; }).length;

    var gain = 0;
    var diff = game.cs.difficulty;
    if (correct) {
      // 收益结构：以「证据链」为主、余灯为辅。
      // 历史配比（chain 35 / lamp 40）导致「少问早猜」严格优于「多问取证」，一局 4 步就结束；
      // 现配比（chain 110 / lamp 15）让多问一句的边际收益显著高于省一盏灯。
      gain = 380 + chain * 110 + game.lampsLeft * 15 + Math.round((avgTrust - 45) * 2);
      if (chain < diff.chainMinForFullCredit) gain -= 180; // 证据链不足，基本靠蒙
      if (leftCount > 0) gain -= 80;
      gain = Math.max(120, gain);
    } else {
      gain = -120;
    }

    var ending;
    if (!correct) ending = '灯灭';
    else if (leftCount > 0) ending = '一灯独明';
    else if (chain >= game.cs.clues.length * 2 && avgTrust >= diff.endingBestTrust) ending = '灯下留名';
    else ending = '破晓';

    game.phase = 'ended';
    game.ending = ending;
    game.result = {
      correct: correct, accused: q.name, impostor: game.guests.filter(function (x) { return x.id === game.cs.impostorId; })[0].name,
      chain: chain, lampsLeft: game.lampsLeft, avgTrust: C.round(avgTrust, 1),
      score: gain, belief: belief(game), ending: ending,
      review: buildReview(game),
      reveal: game.cs.clues.map(function (c) {
        return { clue: c.title, topic: C.topic(c.topic).label, expect: c.expect,
          words: game.guests.map(function (x) { return { name: x.name, value: x.alibi[c.topic] }; }) };
      })
    };
    pushLog(game, 'system', '你点了灯。' + (correct ? '无相现形。' : '灯下站着的，是个活人。') + '结局：' + ending);
    return { ok: true, events: [{ type: 'END', text: ending }], decision: null, result: game.result };
  }

  function conclude(game, reason) {
    if (game.phase === 'ended') return;
    if (reason === 'flee') {
      game.phase = 'ended'; game.ending = '空盏';
      /* v1.8.6：得分 60 → 0。旧值让「把无相逼走」(+60) 反而比「认真推理但指错」(−120) 多 180 分，
         阈值下调到 40/48 让遁走真的会发生之后，这条路会变成「乱逼问也能拿正分」的刷分口。
         语义上「没冤枉人、也没抓到人」就是无功无过，0 分最干净。
         另外 lampsLeft / avgTrust 旧版写死 0，与结算页「灯油还剩半盏」自相矛盾，改用实际值。 */
      var avg = game.guests.reduce(function (a, x) { return a + x.state.trust; }, 0) / game.guests.length;
      game.result = { correct: false, accused: null, impostor: game.guests.filter(function (x) { return x.id === game.cs.impostorId; })[0].name,
        chain: evidenceChain(game), lampsLeft: game.lampsLeft, avgTrust: C.round(avg, 1), score: 0,
        belief: belief(game), ending: '空盏', reason: 'flee', reveal: [] };
      pushLog(game, 'system', '座位空了，灯油还剩半盏。你没能留住他。结局：空盏');
      return;
    }
    // 灯尽：自动按当前信念结算（玩家未主动指认）
    var b = belief(game), best = null, bv = -1;
    Object.keys(b).forEach(function (k) { if (b[k] > bv) { bv = b[k]; best = k; } });
    game.phase = 'playing'; // 让 accuse 正常工作
    accuse(game, best);
  }

  /* ---- 快照：可复现、可导出，供创作手记「运行记录」使用 ---- */
  function snapshot(game) {
    return {
      schema: 'sandeng.state.v1', seed: game.seed, night: game.night, turn: game.turn,
      lampsLeft: game.lampsLeft, phase: game.phase, ending: game.ending,
      impostorId: game.cs.impostorId, lieTopic: game.cs.lieTopic,
      clues: game.cs.clues.map(function (c) { return { id: c.id, topic: c.topic, expect: c.expect }; }),
      guests: game.guests.map(function (q) {
        return { id: q.id, name: q.name, isImpostor: q.isImpostor, state: C.deepClone(q.state),
          memoryLen: q.memory.length, flags: C.deepClone(q.flags) };
      }),
      statements: C.deepClone(game.statements), belief: belief(game), result: C.deepClone(game.result)
    };
  }

  SD.Game = {
    create: create, dispatch: dispatch, listActions: listActions, accuse: accuse,
    belief: belief, evidenceChain: evidenceChain, snapshot: snapshot, guest: guest,
    settledNights: settledNights, syncSession: syncSession, rankTitle: rankTitle
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SD;
})(typeof globalThis !== 'undefined' ? globalThis : this);
