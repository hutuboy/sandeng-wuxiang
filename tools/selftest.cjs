/* 三更灯 · 工程自检 CLI
 * 用法：node tools/selftest.cjs [--seeds 200] [--json out.json] [--demo]
 * 纯 Node 运行，不依赖浏览器；输出可直接作为创作手记的「运行记录」。
 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
['core', 'difficulty', 'logic', 'director', 'npc', 'game', 'agent'].forEach(f => require(path.join(ROOT, 'js', f + '.js')));
const SD = globalThis.SD;

const args = process.argv.slice(2);
function arg(name, def) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; }
const N = parseInt(arg('--seeds', '200'), 10);
const jsonOut = arg('--json', '');

const t0 = Date.now();
const report = SD.Agent.selftest({ seeds: N });

// ---- T7 / T8 / T9：逻辑层不变量（P4 重写，不改动既有 T1–T6 口径）
const D = SD.Difficulty;
const L = SD.Logic;
const TIERS = D ? D.IDS : ['basic'];
const PER = Math.min(N, 60);

// T7 「满足当夜破绽判定者唯一」——四档 × 三夜，且破绽类型 / 算子必须与档位计划一致
(function () {
  let checked = 0, bad = 0, firstBad = null;
  const kindHist = {};
  for (const tier of TIERS) {
    for (let s = 0; s < PER; s++) {
      for (let night = 1; night <= 3; night++) {
        const cs = SD.Director.generate('L' + s, night, tier);
        checked++;
        const plan = L.planFor(tier);
        const flaw = L.flawOf(tier);
        const uniq = cs.logic && cs.logic.expr ? L.uniqueFor(cs, cs.logic.expr) : { unique: false, winners: [] };
        const sol = L.solution(cs);
        const kindOk = !!(cs.flaw && cs.flaw.kind === flaw.kind && cs.flaw.tier === tier);
        const opOk = !!(cs.logic && cs.logic.op === plan.op && cs.logic.op === flaw.op && cs.logic.plan === plan);
        const ok = uniq.unique && sol.unique && cs.logic.unique === true && cs.logicSolvable === true
          && cs.flaw.unique === true && kindOk && opOk;
        if (cs.flaw) kindHist[cs.flaw.kind] = (kindHist[cs.flaw.kind] || 0) + 1;
        if (!ok) {
          bad++;
          if (!firstBad) firstBad = { tier, night, seed: 'L' + s, kind: cs.flaw && cs.flaw.kind, op: cs.logic && cs.logic.op, kindOk, opOk, winners: uniq.winners };
        }
      }
    }
  }
  const pass = bad === 0;
  report.cases.push({
    name: 'T7 破绽判定命中唯一（四档 × 三夜，破绽类型与档位一致）',
    pass, detail: { checked, bad, firstBad, kindHist }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// T8 「破绽类型区分度」——残卷说的性质不是装饰：
//    换值档：两处都要（∧）时无人命中 → 只能靠「至少一处」
//    累积档：「至少一处」（∨）会连只错一条的诱饵一起网进来
//    否定档：全错（∧）会指错那两位清白客
//    恰一档：∧ / ∨ / ¬ 全都不唯一
(function () {
  const checks = [];
  const MODE = {
    substitute: cs => ({ op: 'AND', want: 'winners', wantVal: 0, note: '∧ 竟然有人' }),
    cumulative: cs => ({ op: 'OR', want: 'min', wantVal: 2, note: '∨ 没网进诱饵' }),
    negative: cs => ({ op: 'AND', want: 'notUnique', note: '∧ 竟然唯一' }),
    quantify: cs => ({ op: ['AND', 'OR', 'NAND'], want: 'notUnique', note: '另有算子也唯一' })
  };
  const agg = {};
  for (const tier of TIERS) {
    const kind = L.flawOf(tier).kind;
    agg[tier] = { kind, bad: 0, checked: 0, firstBad: null };
    for (let s = 0; s < PER; s++) {
      for (let night = 1; night <= 3; night++) {
        const cs = SD.Director.generate('K' + s, night, tier);
        const rule = MODE[kind];
        const spec = rule(cs);
        const ops = Array.isArray(spec.op) ? spec.op : [spec.op];
        let ok = true, note = '';
        for (const op of ops) {
          const r = L.uniqueFor(cs, L.buildFormula(cs, op));
          if (spec.want === 'winners' && r.winners.length !== spec.wantVal) { ok = false; note = spec.note + '(' + r.winners.length + ')'; }
          if (spec.want === 'min' && r.winners.length < spec.wantVal) { ok = false; note = spec.note + '(' + r.winners.length + ')'; }
          if (spec.want === 'notUnique' && r.unique) { ok = false; note = op + ' ' + spec.note; }
        }
        if (kind === 'cumulative') {
          const decoy = cs.guests.some(q => !q.isImpostor && q.devSet.length > 0);
          if (!decoy) { ok = false; note = '无结构诱饵'; }
        }
        agg[tier].checked++;
        if (!ok) { agg[tier].bad++; if (!agg[tier].firstBad) agg[tier].firstBad = { night, seed: 'K' + s, note }; }
      }
    }
    checks.push({ tier, kind, bad: agg[tier].bad, checked: agg[tier].checked, pass: agg[tier].bad === 0, firstBad: agg[tier].firstBad });
  }
  const pass = checks.every(c => c.pass);
  report.cases.push({
    name: 'T8 破绽类型区分度：用错判定会指错人 / 筛空 / 命中两人',
    pass,
    detail: {
      tiers: checks.map(c => c.tier + '(' + c.kind + '):' + (c.pass ? 'ok' : c.bad + '/' + c.checked)),
      firstBad: checks.filter(c => !c.pass)[0] || null
    }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// T9 「改口」只在第三夜的无相身上发生，且清白客人的证词恒等
//    （与 T3「重复提问证词一致」互补：T3 管清白客，T9 管无相的行为破绽）
(function () {
  let checked = 0, bad = 0, firstBad = null;
  const perNight = Math.min(PER, 40);
  for (const tier of TIERS) {
    for (let s = 0; s < perNight; s++) {
      for (let night = 1; night <= 3; night++) {
        const cs = SD.Director.generate('DR' + s, night, tier);
        checked++;
        const imp = cs.guests.filter(q => q.isImpostor)[0];
        const t = cs.drift ? cs.drift.topic : null;
        let ok = true, note = '';
        if (night >= 3) {
          if (!cs.drift || cs.drift.guestId !== cs.impostorId) { ok = false; note = '第三夜无改口标记'; }
          else {
            // 模拟两句证词：第一句照原口径，第二句换成别的值
            const base = imp.alibi[t];
            const alt = SD.Core.topic(t).values.filter(v => v !== base)[0];
            const st = [{ guestId: imp.id, topic: t, value: base }, { guestId: imp.id, topic: t, value: alt }];
            const drift = L.driftOf(cs, st);
            if (!(drift.length === 1 && drift[0] === imp.id)) { ok = false; note = 'driftOf 未识别无相'; }
            const j = L.judge(cs, st);
            if (!j.unique || j.byDrift !== imp.id) { ok = false; note = 'judge 未因改口收口'; }
            // 清白客两条一致时不许被标为改口
            const innocent = cs.guests.filter(q => !q.isImpostor)[0];
            const st2 = [{ guestId: innocent.id, topic: t, value: innocent.alibi[t] }, { guestId: innocent.id, topic: t, value: innocent.alibi[t] }];
            if (L.driftOf(cs, st2).length !== 0) { ok = false; note = '清白客被误判改口'; }
          }
        } else if (cs.drift) { ok = false; note = '非第三夜却有改口标记'; }
        if (!ok) { bad++; if (!firstBad) firstBad = { tier, night, seed: 'DR' + s, note }; }
      }
    }
  }
  const pass = bad === 0;
  report.cases.push({ name: 'T9 改口破绽：仅第三夜无相改口，清白客证词恒等', pass, detail: { checked, bad, firstBad } });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// T10 「对簿」的信息经济与不变量（P5）
//   ① 一次对簿恰好耗 1 盏灯；② 至多开出「在座人数」条证词，且话题就是被对簿的那一件；
//   ③ 不制造假证词：同一人同一话题不得出现两种说法（第三夜无相的改口另算）；
//   ④ 在座不足两人 / 灯已燃尽时拒绝；
//   ⑤ 信息经济底线：一次对簿平均换回 ≥2 格，否则「一灯三格」的名头是假的。
(function () {
  let checked = 0, bad = 0, firstBad = null;
  const perNight = Math.min(PER, 24);
  const cellStat = {};
  for (const tier of TIERS) {
    let cells = 0, rounds = 0;
    for (let s = 0; s < perNight; s++) {
      for (let night = 1; night <= 3; night++) {
        checked++;
        const gm = SD.Game.create('CF' + s, night, { auto: true, tierId: tier });
        const topic = gm.cs.clues[0].topic;
        const present = gm.guests.filter(q => !q.flags.left).length;
        const lamps0 = gm.lampsLeft, st0 = gm.statements.length;
        const res = SD.Game.dispatch(gm, { type: 'CONFRONT', topic });
        const opened = gm.statements.length - st0;
        let note = '';
        if (!res.ok) note = '对簿被拒：' + res.error;
        else if (gm.lampsLeft !== lamps0 - 1) note = '灯数未恰好减一';
        else if (opened > present) note = '落格数超过在座人数';
        else {
          const fresh = gm.statements.slice(st0);
          /* 对簿问的是这一件，但「交付 / 交心」两条分支会主动摊开关键话题 —— 那是设计，不是越界。
             越界的定义收紧为：落进来的证词既不是被对簿的话题、也没有 byGift/byConfide 标记。 */
          const offTopic = fresh.filter(x => x.topic !== topic && !x.byGift && !x.byConfide);
          if (offTopic.length) note = '落入了别的话题（且非交付/交心）';
          if (fresh.some(x => !gm.cs.guests.some(q => q.id === x.guestId))) note = '证词主人不存在';
          const ev = res.events.filter(e => e.type === 'STATEMENTS')[0];
          if (!note && opened > 0 && (!ev || ev.data.length !== opened)) note = '事件与入簿条数不一致';
          const before = {};
          gm.statements.slice(0, st0).forEach(x => { if (x.topic === topic) before[x.guestId] = x.value; });
          const dup = fresh.filter(x => before[x.guestId] !== undefined && before[x.guestId] !== x.value);
          const driftOk = gm.cs.drift && dup.length > 0 && dup.every(x => x.guestId === gm.cs.drift.guestId);
          if (!note && dup.length && !driftOk) note = '同一人同一话题出现两种说法';
          if (!note) { cells += opened; rounds++; }
        }
        if (note) { bad++; if (!firstBad) firstBad = { tier, night, seed: 'CF' + s, note }; }
      }
    }
    cellStat[tier] = rounds ? +(cells / rounds).toFixed(2) : 0;
  }
  // ④ 边界：在座不足两人 / 灯已燃尽
  const gEdge = SD.Game.create('CFEDGE', 1, { auto: true, tierId: TIERS[0] });
  gEdge.guests[0].flags.left = true; gEdge.guests[1].flags.left = true;
  const rEdge = SD.Game.dispatch(gEdge, { type: 'CONFRONT', topic: gEdge.cs.clues[0].topic });
  if (rEdge.ok) { bad++; if (!firstBad) firstBad = { tier: TIERS[0], night: 1, seed: 'CFEDGE', note: '在座不足两人却允许对簿' }; }
  const gNo = SD.Game.create('CFNOLAMP', 1, { auto: true, tierId: TIERS[0] });
  gNo.lampsLeft = 0;
  const rNo = SD.Game.dispatch(gNo, { type: 'CONFRONT', topic: gNo.cs.clues[0].topic });
  if (rNo.ok) { bad++; if (!firstBad) firstBad = { tier: TIERS[0], night: 1, seed: 'CFNOLAMP', note: '灯已燃尽却允许对簿' }; }

  const thin = Object.keys(cellStat).filter(k => cellStat[k] < 2.0);
  const pass = bad === 0 && thin.length === 0;
  report.cases.push({
    name: 'T10 对簿：1 灯换至多三格、不造假证词、平均换回 ≥2 格',
    pass,
    detail: { checked, bad, firstBad, avgOpenedPerConfront: cellStat, thinTiers: thin }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T11 残卷文案的字面含义必须与引擎判定等价 ───────────────────────────────
// 这是本轮修复的核心回归防线：旧版「处处都对不上」是全称量词，而 AND 只吃前 2 条，
// 初级档第三夜多发第 3 条共识干扰件 → 按文案字面筛「无人满足」（实测 0%）。
// 断言方式刻意**不复用 cs.logic.expr**，而是按玩家看到的文案逐档重写筛选规则。
(function () {
  let checked = 0, bad = 0, firstBad = null;
  function literalHit(tier, dev, topics) {
    const v = topics.map(t => dev[t]);
    if (tier === 'novice') return v.some(x => x === true);          // 有一处对不上
    if (tier === 'basic') return v.filter(x => x === true).length >= 2; // 两处都对不上
    if (tier === 'advanced') return v.filter(x => x === true).length === 1; // 恰好只错一处
    return v.filter(x => x === false).length >= Math.ceil(v.length / 2);    // 多数对得上
  }
  for (const tier of TIERS) {
    for (let s = 0; s < PER; s++) {
      for (let night = 1; night <= 3; night++) {
        const cs = SD.Director.generate('LT' + s, night, tier);
        const dev = L.devFromAlibi(cs);
        const topics = cs.clues.map(c => c.topic);
        const pred = cs.guests.filter(q => literalHit(tier, dev[q.id], topics)).map(q => q.id);
        checked++;
        if (!(pred.length === 1 && pred[0] === cs.impostorId)) {
          bad++;
          if (!firstBad) firstBad = { tier, night, seed: 'LT' + s, pred, impostor: cs.impostorId };
        }
      }
    }
  }
  const pass = bad === 0;
  report.cases.push({
    name: 'T11 残卷文案字面筛人 = 唯一命中无相（四档 × 三夜）',
    pass, detail: { checked, bad, firstBad }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T12 改口不得把犯人「洗白」─────────────────────────────────────────────
// 第三夜无相被问第二次会改口；改口后的值**必须仍然与物证不符**。
// 旧版备选池只排除 base，35% 会随机说出物证真值 → 残卷式不再命中他。
(function () {
  let checked = 0, bad = 0, firstBad = null;
  for (const tier of TIERS) {
    for (let s = 0; s < PER; s++) {
      const g = SD.Game.create('DW' + s, 3, { tierId: tier });
      const d = g.cs.drift;
      if (!d) continue;
      const imp = g.guests.filter(q => q.id === d.guestId)[0];
      const clue = g.cs.clues.filter(c => c.topic === d.topic)[0];
      if (!imp || !clue) continue;
      SD.Game.dispatch(g, { type: 'ASK', guestId: imp.id, topic: d.topic, tone: 'warm' }, { forceNpcAction: 'ANSWER_TRUE' });
      SD.Game.dispatch(g, { type: 'ASK', guestId: imp.id, topic: d.topic, tone: 'warm' }, { forceNpcAction: 'ANSWER_TRUE' });
      const list = g.statements.filter(x => x.guestId === imp.id && x.topic === d.topic);
      checked++;
      const second = list[list.length - 1];
      if (list.length > 1 && second && second.value === clue.expect) {
        bad++;
        if (!firstBad) firstBad = { tier, seed: 'DW' + s, topic: d.topic, expect: clue.expect, said: second.value, note: '改口说出了物证真值' };
      }
    }
  }
  const pass = bad === 0;
  report.cases.push({
    name: 'T12 改口后的说法仍与物证不符（不得洗白）',
    pass, detail: { checked, bad, firstBad }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T13 交付 / 交心不得成为「一盏灯读出答案」的后门 ────────────────────────
// 旧版两条分支固定揭示 lieTopic（无相唯一说谎的那一格），低档三人各送一次礼即可锁定。
// 现在改为随机给一条尚未问过的有效物证话题，断言「三人各送一次不能形成唯一区分」。
(function () {
  let checked = 0, bad = 0, firstBad = null;
  for (const tier of TIERS) {
    for (let s = 0; s < PER; s++) {
      const g = SD.Game.create('GF' + s, 1, { tierId: tier });
      for (const q of g.guests.slice()) {
        SD.Game.dispatch(g, { type: 'ASK', guestId: q.id, topic: g.cs.clues[0].topic, tone: 'warm' }, { forceNpcAction: 'GIFT' });
      }
      const expectOf = {};
      g.cs.clues.forEach(c => { expectOf[c.topic] = c.expect; });
      const byTopic = {};
      g.statements.filter(x => x.byGift).forEach(x => {
        (byTopic[x.topic] = byTopic[x.topic] || []).push(x);
      });
      /* 只防「直接锁定无相」：三人若在同一话题上开口、且唯一不符者恰是无相，等于白送答案。
         唯一不符者是**无辜诱饵**不算泄露 —— 诱饵本来就该误导玩家，那是设计意图，不是后门。 */
      let leak = false;
      Object.keys(byTopic).forEach(t => {
        const arr = byTopic[t];
        if (arr.length < g.guests.length) return;      // 三人没在同一话题上开口，无法横向比
        const devi = arr.filter(x => x.value !== expectOf[t]);
        if (devi.length === 1 && devi[0].guestId === g.cs.impostorId) leak = true;
      });
      checked++;
      if (leak) {
        bad++;
        if (!firstBad) firstBad = { tier, seed: 'GF' + s, note: '三人各送一次礼即直接锁定无相' };
      }
    }
  }
  const pass = bad === 0;
  report.cases.push({
    name: 'T13 交付/交心不泄露唯一区分（低档不得三盏灯锁定）',
    pass, detail: { checked, bad, firstBad }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T14 信息完整时，灯尽自动结算不得指错 ────────────────────────────────────
// belief 是「灯烧完自动指认」的唯一依据。旧版在三人后验并列时用 `>` 严格比较，
// 永远选第一位客人（系统性指向 g0）。
(function () {
  let checked = 0, bad = 0, firstBad = null;
  for (const tier of TIERS) {
    for (let s = 0; s < PER; s++) {
      for (let night = 1; night <= 3; night++) {
        const g = SD.Game.create('BL' + s, night, { tierId: tier });
        const st = [];
        for (const q of g.guests) for (const c of g.cs.clues) {
          st.push({ guestId: q.id, guestName: q.name, topic: c.topic, value: q.alibi[c.topic] });
        }
        const fake = { cs: g.cs, guests: g.guests, statements: st };
        const b = SD.Game.belief(fake);
        let best = null, bv = -1;
        Object.keys(b).forEach(k => { if (b[k] > bv) { bv = b[k]; best = k; } });
        checked++;
        if (best !== g.cs.impostorId) {
          bad++;
          if (!firstBad) firstBad = { tier, night, seed: 'BL' + s, belief: b, best, impostor: g.cs.impostorId };
        }
      }
    }
  }
  const pass = bad === 0;
  report.cases.push({
    name: 'T14 信息完整时灯尽自动结算指向无相（belief 不得系统性偏向首位）',
    pass, detail: { checked, bad, firstBad }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T15 三夜会话记账：重打同一夜不得重复记账，评级不得倒挂 ──────────────────
// 结算屏有「重来这一夜」按钮。旧实现在 endNight 里 `totalScore += score` + `nights.push(...)`，
// 重打一次同一夜就记两条（实测第一夜 1060 分 → 重来再胜 → 2120）；三夜表出现 4 行（第一夜两次）；
// 评级按「记录条数」数命中，第二夜灯灭仍评「守夜人」；云榜还会把两夜的上报成三夜。
// 修法是把记账下沉成纯函数：以「夜」为键归并，totalScore / correctCount 每次重算而非累加。
(function () {
  const G = SD.Game;
  let checked = 0, bad = 0, firstBad = null;
  const check = (cond, detail) => { checked++; if (!cond) { bad++; if (!firstBad) firstBad = detail; } };

  // ① 三条记录（1/1/2）应归并成两条，总分只算一次
  const s1 = { nights: [
    { night: 1, correct: true, score: 1060 },
    { night: 1, correct: true, score: 1060 },
    { night: 2, correct: false, score: -120 }
  ], totalScore: 2000 };
  const n1 = G.syncSession(s1);
  check(n1.length === 2, { case: 'dedupe', got: n1.length });
  check(n1.map(n => n.night).join(',') === '1,2', { case: 'night-order', got: n1.map(n => n.night) });
  check(s1.totalScore === 940, { case: 'total-recalc', got: s1.totalScore, want: 940 });
  check(s1.correctCount === 1, { case: 'correct-count', got: s1.correctCount, want: 1 });

  // ② 同夜重打以「最后一次」结算为准
  const s2 = { nights: [{ night: 3, correct: false, score: -120 }, { night: 3, correct: true, score: 700 }] };
  G.syncSession(s2);
  check(s2.totalScore === 700, { case: 'last-wins', got: s2.totalScore, want: 700 });
  check(s2.correctCount === 1, { case: 'last-wins-correct', got: s2.correctCount, want: 1 });

  // ③ 评级不倒挂：correct=4（重打能凑出来）必须仍是最高档，不能掉到「夜行人」
  check(G.rankTitle(4) === '守夜人', { case: 'rank-4', got: G.rankTitle(4) });
  check(G.rankTitle(5) === '守夜人', { case: 'rank-5', got: G.rankTitle(5) });
  check(G.rankTitle(3) === '守夜人' && G.rankTitle(2) === '掌灯人' &&
        G.rankTitle(1) === '值夜人' && G.rankTitle(0) === '夜行人', { case: 'rank-chain' });

  // ④ 真实一局：同一夜结算两次，session 只能留一条，总分等于该夜得分
  const g = SD.Game.create('T15', 1, { tierId: 'basic' });
  SD.Game.dispatch(g, { type: 'ACCUSE', guestId: g.cs.impostorId });
  const s3 = { nights: [], totalScore: 0 };
  [0, 1].forEach(() => {
    s3.nights.push({ night: g.night, correct: g.result.correct, score: g.result.score,
      chain: g.result.chain, lampsLeft: g.result.lampsLeft });
    G.syncSession(s3);
  });
  check(s3.nights.length === 1, { case: 'real-dedupe', got: s3.nights.length, want: 1 });
  check(s3.totalScore === g.result.score, { case: 'real-total', got: s3.totalScore, want: g.result.score });

  // ⑤ 评级跟「已完成的夜」走：两夜全胜只能是掌灯人
  const s4 = { nights: [{ night: 1, correct: true, score: 500 }, { night: 2, correct: true, score: 500 }] };
  G.syncSession(s4);
  check(G.rankTitle(s4.correctCount) === '掌灯人', { case: 'rank-2of3', got: G.rankTitle(s4.correctCount) });

  const pass = bad === 0;
  report.cases.push({
    name: 'T15 重打同一夜不重复记账、评级不倒挂（会话层以「夜」为键）',
    pass, detail: { checked, bad, firstBad }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T16 「灯下留名」门槛必须落在本档真实可达的信任区间内 ──────────────────────
// v1.8.6 的教训：两条门槛（chain ≥ clueCount×2、avgTrust ≥ endingBestTrust）抢同一种资源（灯），
// 而灯数随档位降、门槛随档位升 —— 方向相反，于是高级档 360/360 拿不到最高结局，代码却「看起来没问题」。
// 这里把「可达」写成可复算的下界：起始平均信任的最大观测值 + 8 × 能腾出来的灯数（每盏添茶全场 +8，
// 已是单灯最大增益）≥ 门槛。对簿一灯最多换在座人数的格数，所以凑够 chain 至少要 ceil(need/3) 盏灯。
// 同时断言门槛随档位单调不降，防止手抖把 58 写成 85。
(function () {
  const G = SD.Game, D = SD.Difficulty;
  let checked = 0, bad = 0, firstBad = null;
  const rows = [];
  const SEEDS = 24;
  for (const tier of D.IDS) {
    for (let night = 1; night <= 3; night++) {
      // 起始平均信任的最大观测值（同一档同一夜跑 24 个种子取最大）
      let startMax = 0;
      for (let i = 0; i < SEEDS; i++) {
        const g = SD.Game.create('T16' + i, night, { tierId: tier });
        const avg = g.guests.reduce((a, q) => a + q.state.trust, 0) / g.guests.length;
        if (avg > startMax) startMax = avg;
      }
      const p0 = SD.Game.create('T16', night, { tierId: tier });
      const need = p0.cs.clues.length * 2;
      const lamps = p0.cs.lamps;
      const cellsPerLamp = Math.max(1, Math.min(3, p0.guests.length));
      const minLampsForChain = Math.ceil(need / cellsPerLamp);
      const spare = Math.max(0, lamps - minLampsForChain);
      const bound = startMax + 8 * spare;
      const th = D.apply(tier, { night }).endingBestTrust;
      checked++;
      const ok = bound >= th;
      rows.push({ tier, night, lamps, need, minLampsForChain, bound: +bound.toFixed(1), th, ok });
      if (!ok) { bad++; if (!firstBad) firstBad = rows[rows.length - 1]; }
    }
  }
  // 门槛随档位单调不降（同夜比较）
  for (let night = 1; night <= 3; night++) {
    for (let i = 1; i < D.IDS.length; i++) {
      const lo = D.apply(D.IDS[i - 1], { night }).endingBestTrust;
      const hi = D.apply(D.IDS[i], { night }).endingBestTrust;
      checked++;
      if (hi < lo) { bad++; if (!firstBad) firstBad = { case: 'monotone', night, prev: lo, next: hi }; }
    }
  }
  const pass = bad === 0;
  report.cases.push({
    name: 'T16 「灯下留名」门槛落在可达信任区间内（四档 × 三夜）',
    pass, detail: { checked, bad, firstBad, rows }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

// ── T17 读档不得沿用旧契约：只校正 6 项阈值，不动已经烘进残卷的 6 个结构性字段 ──────
// v1.8.6 的教训：契约值重标定（endingBestTrust 65→58 等）后，continueRun 只「补空洞」，
// 已有值一律不动 ⇒ 老存档继续跑旧规则，同一版本出现两套判定，而且测不出来（两边都"能玩"）。
// 这里把「读档必须收敛到当前契约」写成不变量：refreshThresholds 幂等、只碰阈值、不改结构键。
(function () {
  const D = SD.Difficulty, G = SD.Game;
  let checked = 0, bad = 0, firstBad = null;
  const fail = (info) => { bad++; if (!firstBad) firstBad = info; };

  // 旧契约值（v1.8.6 之前的 6 项阈值，故意写坏）
  const STALE = {
    trustMaskBelow: 40, tensionLeaveAt: 65, fleeSuspicionAt: 55,
    suspicionGainScale: 1.00, chainMinForFullCredit: 3, endingBestTrust: 65
  };

  for (const tier of D.IDS) {
    for (let night = 1; night <= 3; night++) {
      const full = D.apply(tier, { night });

      // ① 旧值 + 与当前契约不同的结构键，模拟一份跨版本存档
      const cs = Object.assign({}, STALE, {
        night: night, tier: tier, configId: D.SCHEMA_VERSION,
        lamps: 99, clueCount: 99, evadeBoost: -9, temperature: 9, redHerring: false, allowFlee: false
      });
      const structSnapshot = { lamps: 99, clueCount: 99, evadeBoost: -9, temperature: 9, redHerring: false, allowFlee: false };
      const changed = D.refreshThresholds(cs, tier, night);

      // ① 6 项阈值全部收敛到当前契约
      for (const k of D.THRESHOLD_KEYS) {
        checked++;
        if (cs[k] !== full[k]) fail({ case: 'threshold', tier, night, k, got: cs[k], want: full[k] });
      }
      // ② 结构性 6 键一个都不许动（残卷长度、NPC 状态已经按它们生成）
      for (const k of Object.keys(structSnapshot)) {
        checked++;
        if (cs[k] !== structSnapshot[k]) fail({ case: 'structural-touched', tier, night, k, got: cs[k], want: structSnapshot[k] });
      }
      // ③ night / tier / configId 保留（readback 只认这三个身份字段）
      checked++;
      if (cs.night !== night || cs.tier !== tier || cs.configId !== D.SCHEMA_VERSION) {
        fail({ case: 'identity', tier, night, got: [cs.night, cs.tier, cs.configId] });
      }
      // ④ 改动键名只能落在阈值集合内
      checked++;
      if (changed.some(k => D.THRESHOLD_KEYS.indexOf(k) < 0)) fail({ case: 'changed-outside', tier, night, changed });
      // ⑤ 幂等：第二次校正必须报 0 项改动（否则每次读档都弹提示）
      checked++;
      if (D.refreshThresholds(cs, tier, night).length !== 0) fail({ case: 'not-idempotent', tier, night });
    }
  }

  // ⑥ 字段集本身：6 项阈值是 13 项运行期字段里除 7 项结构键之外的补集
  const structural = D.PARAM_KEYS.filter(k => D.THRESHOLD_KEYS.indexOf(k) < 0);
  checked++;
  if (D.PARAM_KEYS.length !== 13) fail({ case: 'param-keys-len', got: D.PARAM_KEYS.length });
  checked++;
  if (structural.length !== 7) fail({ case: 'structural-len', got: structural, keys: structural });
  checked++;
  if (D.THRESHOLD_KEYS.some(k => D.PARAM_KEYS.indexOf(k) < 0)) fail({ case: 'threshold-not-in-param', keys: D.THRESHOLD_KEYS });

  // ⑦ 脏入参不抛错（读档时 cs.difficulty 可能整个缺失）
  checked++;
  if (D.refreshThresholds(null, 'basic', 1).length !== 0) fail({ case: 'null-input' });
  checked++;
  if (D.refreshThresholds(undefined, 'basic', 1).length !== 0) fail({ case: 'undefined-input' });

  // ⑧ 联动：结算页 review 的 needTrust 读的就是 cs.difficulty.endingBestTrust，
  //    所以校正前后必须跟着变 —— 这条防的是「阈值改了但判定链没接上」。
  const before = G.create('T17', 1, { tierId: 'basic' });
  before.cs.difficulty.endingBestTrust = 99;
  const rvBefore = G.accuse(before, before.guests[0].id).result.review;
  checked++;
  if (rvBefore.needTrust !== 99) fail({ case: 'review-reads-stale', got: rvBefore.needTrust });
  const after = G.create('T17', 1, { tierId: 'basic' });
  after.cs.difficulty.endingBestTrust = 99;
  D.refreshThresholds(after.cs.difficulty, 'basic', 1);
  const rvAfter = G.accuse(after, after.guests[0].id).result.review;
  const wantTrust = D.apply('basic', { night: 1 }).endingBestTrust;
  checked++;
  if (rvAfter.needTrust !== wantTrust) fail({ case: 'review-not-refreshed', got: rvAfter.needTrust, want: wantTrust });

  // ⑨ 老存档没有 cs.trustBase：不得拿写死的 45 去判「信任不够」（高档真实基线 52~56，
  //    那会凭空报「最高结局不可达」）。这条维度应当整体跳过，而不是给个更悲观的值。
  const legacy = G.create('T17L', 1, { tierId: 'advanced' });
  delete legacy.cs.trustBase;
  const rvLegacy = G.accuse(legacy, legacy.guests[0].id).result.review;
  checked++;
  if (rvLegacy.trustKnown !== false) fail({ case: 'legacy-trust-known', got: rvLegacy.trustKnown });
  checked++;
  if (rvLegacy.trustOk !== true) fail({ case: 'legacy-trust-ok-should-skip', got: rvLegacy.trustOk });
  checked++;
  if (rvLegacy.trustBound !== null) fail({ case: 'legacy-trust-bound', got: rvLegacy.trustBound });

  const pass = bad === 0;
  report.cases.push({
    name: 'T17 读档把阈值校正到当前契约、且只碰阈值（跨版本存档不跑旧规则）',
    pass, detail: { checked, bad, firstBad, wantTrust }
  });
  report.summary.total += 1;
  if (pass) report.summary.passed += 1;
  report.summary.failed = report.summary.total - report.summary.passed;
  report.summary.allPass = report.summary.passed === report.summary.total;
})();

report.generatedAt = new Date().toISOString();

report.elapsedMs = Date.now() - t0;
report.runtime = 'node ' + process.version;

if (arg('--demo', '') !== '' || args.includes('--demo')) {
  report.defectDemo = SD.Agent.defectDemo('DEFECT_F01');
  const tr = SD.Agent.run('DEMO_TRACE', 3);
  report.demoTrace = {
    seed: tr.seed, night: tr.night, initialState: tr.initialState,
    actions: tr.actions, correct: tr.correct, steps: tr.steps
  };
}

console.log('\n=== 三更灯 · 工程自检 ===');
console.log('随机种子组:', report.seeds, '| 耗时:', report.elapsedMs, 'ms |', report.runtime);
report.cases.forEach(c => {
  console.log((c.pass ? '  PASS  ' : '  FAIL  ') + c.name);
  console.log('         ' + JSON.stringify(c.detail).slice(0, 260));
});
console.log('---');
console.log('汇总:', JSON.stringify(report.summary));
if (report.defectDemo) console.log('缺陷复现 F-01 reproduced =', report.defectDemo.reproduced);
if (jsonOut) {
  fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2), 'utf8');
  console.log('已写出:', jsonOut);
}
process.exit(report.summary.allPass ? 0 : 1);
