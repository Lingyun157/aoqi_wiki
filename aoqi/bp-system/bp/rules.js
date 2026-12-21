/* 奥奇 1v1 BP 规则引擎（纯逻辑，可在浏览器与 Node 中共用）
 *
 * 新规则（单局）：
 *   三个独立池：龙尊 / 通灵 / 其他，按步骤类别取用，互不串池。
 *   每方阵容：Ban 龙尊2 + 通灵1 + 其他3；Pick 龙尊2 + 通灵1 + 其他4（共7只）。
 *   选用精灵即确定站位（龙尊1/2、通灵1、其他1~4）。
 *   BP 流程共 17 回合，每回合 1 分钟；一个回合内连续操作 1~2 个槽位：
 *     1 左ban龙尊1      2 右ban龙尊1+2    3 左ban龙尊2+通灵1  4 右ban通灵1
 *     5 左pick龙尊1     6 右pick龙尊1+2   7 左pick龙尊2+通灵1 8 右pick通灵1
 *     9 右ban其他1      10 左ban其他1+2   11 右ban其他2+3     12 左ban其他3
 *     13 右pick其他1    14 左pick其他1+2  15 右pick其他2+3    16 左pick其他3+4
 *     17 右pick其他4
 *   BP 结束后进入独立布阵阶段（120s，3×3 九宫格）。
 *
 * 阶段：idle → ban/pick（随当前回合交替）→ deploy → done
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BPRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STEP_DURATION = 60;      // 每回合 1 分钟
  const DEPLOY_DURATION = 120;   // 布阵 2 分钟
  const SLOT_LABEL = {
    dragon: ['龙尊1', '龙尊2'],
    spirit: ['通灵1'],
    other: ['其他1', '其他2', '其他3', '其他4']
  };

  // 权威流程表：每回合 = { side, action, ops:[{cat,slot}] }
  // slot 为扁平数组下标：龙尊=0/1，通灵=2，其他=3/4/5/6
  const ORDER = [
    { side: 'A', action: 'ban',  ops: [{ cat: 'dragon', slot: 0 }] },
    { side: 'B', action: 'ban',  ops: [{ cat: 'dragon', slot: 0 }, { cat: 'dragon', slot: 1 }] },
    { side: 'A', action: 'ban',  ops: [{ cat: 'dragon', slot: 1 }, { cat: 'spirit', slot: 2 }] },
    { side: 'B', action: 'ban',  ops: [{ cat: 'spirit', slot: 2 }] },

    { side: 'A', action: 'pick', ops: [{ cat: 'dragon', slot: 0 }] },
    { side: 'B', action: 'pick', ops: [{ cat: 'dragon', slot: 0 }, { cat: 'dragon', slot: 1 }] },
    { side: 'A', action: 'pick', ops: [{ cat: 'dragon', slot: 1 }, { cat: 'spirit', slot: 2 }] },
    { side: 'B', action: 'pick', ops: [{ cat: 'spirit', slot: 2 }] },

    { side: 'B', action: 'ban',  ops: [{ cat: 'other', slot: 3 }] },
    { side: 'A', action: 'ban',  ops: [{ cat: 'other', slot: 3 }, { cat: 'other', slot: 4 }] },
    { side: 'B', action: 'ban',  ops: [{ cat: 'other', slot: 4 }, { cat: 'other', slot: 5 }] },
    { side: 'A', action: 'ban',  ops: [{ cat: 'other', slot: 5 }] },

    { side: 'B', action: 'pick', ops: [{ cat: 'other', slot: 3 }] },
    { side: 'A', action: 'pick', ops: [{ cat: 'other', slot: 3 }, { cat: 'other', slot: 4 }] },
    { side: 'B', action: 'pick', ops: [{ cat: 'other', slot: 4 }, { cat: 'other', slot: 5 }] },
    { side: 'A', action: 'pick', ops: [{ cat: 'other', slot: 5 }, { cat: 'other', slot: 6 }] },
    { side: 'B', action: 'pick', ops: [{ cat: 'other', slot: 6 }] }
  ];

  const BAN_SLOTS = 6;  // 龙尊2 + 通灵1 + 其他3
  const PICK_SLOTS = 7; // 龙尊2 + 通灵1 + 其他4

  function clone(s) { return JSON.parse(JSON.stringify(s)); }

  function initialState() {
    return {
      version: 1,
      phase: 'idle',
      step: 0,   // 回合索引
      sub: 0,    // 当前回合内第几个原子操作
      ban:  { A: Array(BAN_SLOTS).fill(null),  B: Array(BAN_SLOTS).fill(null) },
      pick: { A: Array(PICK_SLOTS).fill(null), B: Array(PICK_SLOTS).fill(null) },
      // 玩家主动跳过龙尊/通灵后，该方该类后续 pick 位自动跳过
      skipped: { A: { dragon: false, spirit: false }, B: { dragon: false, spirit: false } },
      deploy: { A: Array(9).fill(null), B: Array(9).fill(null) },
      // 计分板：导播判定胜负后手动加分，与 BP 流程独立
      score: { A: 0, B: 0 },
      timer: { running: false, deadline: 0, remaining: STEP_DURATION, scope: '' },
      log: [],
      updatedAt: 0
    };
  }

  // 当前回合（含 side/action/ops 与进度）
  function currentTurn(s) {
    if (s.phase !== 'ban' && s.phase !== 'pick') return null;
    const t = ORDER[s.step];
    if (!t) return null;
    const op = t.ops[s.sub] || null;
    return { ...t, op, opIndex: s.sub, step: s.step };
  }

  function usedIds(s) {
    const ids = [];
    for (const side of ['A', 'B']) {
      for (const arr of [s.ban[side], s.pick[side]]) {
        for (const x of arr) if (x != null) ids.push(Number(x));
      }
    }
    return new Set(ids);
  }
  function isUsed(s, id) { return usedIds(s).has(Number(id)); }

  function startTimer(s, scope, duration, now) {
    s.timer = { running: true, deadline: now + duration * 1000, remaining: duration, scope };
  }
  function resetTimer(s, now) { startTimer(s, s.phase, STEP_DURATION, now); }

  function start(s, now) {
    const next = initialState();
    next.version = (s.version || 0) + 1;
    next.phase = 'ban';
    startTimer(next, 'ban', STEP_DURATION, now);
    next.updatedAt = now;
    return { ok: true, state: next };
  }
  function reset(s, now) {
    const next = initialState();
    next.version = (s.version || 0) + 1;
    next.updatedAt = now;
    return { ok: true, state: next };
  }

  function catPool(pools, cat) {
    if (!pools) return null;
    if (pools.all && pools.all.size && !pools[cat]) return pools.all; // 兼容旧 Set
    return pools[cat] || null;
  }

  // 扁平槽位下标 → 展示名：龙尊0/1，通灵2，其他3/4/5/6
  function slotLabel(cat, slot) {
    if (cat === 'dragon') return '龙尊' + (Number(slot) + 1);
    if (cat === 'spirit') return '通灵' + (Number(slot) - 1);
    return '其他' + (Number(slot) - 2);
  }
  function opLabel(op) { return op ? slotLabel(op.cat, op.slot) : ''; }

  // 推进一个原子操作；跨过回合时重置计时，跨过最后回合进入布阵
  function advanceOne(next, now, note) {
    next.sub++;
    const turn = ORDER[next.step];
    if (next.sub < turn.ops.length) return;

    next.step++;
    next.sub = 0;
    if (next.step >= ORDER.length) {
      next.phase = 'deploy';
      startTimer(next, 'deploy', DEPLOY_DURATION, now);
      next.log.push({ t: now, text: (note || '') + 'BP 完成，进入布阵阶段（120s）' });
      return;
    }
    const nt = ORDER[next.step];
    next.phase = nt.action;
    resetTimer(next, now); // 新回合重新计时 60s
  }

  /* 提交一个精灵。
   * id=null 且 action='pick' 且类别为 dragon/spirit 时视为跳过。 */
  function applyAction(s, side, action, id, now, pools) {
    const next = clone(s);
    const turn = currentTurn(next);
    if (!turn) return { ok: false, error: '当前不处于 Ban/Pick 阶段', state: s };
    if (turn.side !== side) return { ok: false, error: '现在轮到 ' + turn.side + ' 方操作', state: s };
    if (turn.action !== action) return { ok: false, error: '当前回合是' + (turn.action === 'ban' ? '禁用' : '选择') + '，不能' + (action === 'ban' ? '禁用' : '选择'), state: s };

    const op = turn.op;
    if (!op) return { ok: false, error: '回合已结束', state: s };

    const isSkip = id === null || id === undefined || id === 'skip';
    if (isSkip && !(action === 'pick' && (op.cat === 'dragon' || op.cat === 'spirit'))) {
      return { ok: false, error: '只有龙尊/通灵选择位可以跳过', state: s };
    }

    let num = null;
    if (!isSkip) {
      num = Number(id);
      if (!Number.isFinite(num)) return { ok: false, error: '无效精灵 ID', state: s };
      const pool = catPool(pools, op.cat);
      if (pool && !pool.has(num)) {
        const label = op.cat === 'dragon' ? '龙尊' : op.cat === 'spirit' ? '通灵' : '其他';
        return { ok: false, error: '该精灵不在' + label + '池', state: s };
      }
      if (isUsed(next, num)) return { ok: false, error: '该精灵已被禁用或选择', state: s };
    }

    next[action][side][op.slot] = isSkip ? null : num;
    if (isSkip && action === 'pick') next.skipped[side][op.cat] = true;

    const who = side === 'A' ? '左' : '右';
    const verb = action === 'ban' ? '禁用' : '选择';
    const what = isSkip ? '跳过' + opLabel(op) : (num + '（' + opLabel(op) + '）');
    next.log.push({ t: now, text: who + '方' + verb + ' ' + what });

    advanceOne(next, now, '');
    next.version++;
    next.updatedAt = now;
    return { ok: true, state: next };
  }

  function pickAutoId(s, pool, rand) {
    const used = usedIds(s);
    const cands = [...(pool || [])].filter(id => !used.has(Number(id)));
    if (!cands.length) return null;
    const r = typeof rand === 'function' ? rand() : 0.5;
    return cands[Math.min(cands.length - 1, Math.floor(r * cands.length))];
  }

  /* 超时：把当前回合剩余的所有原子操作自动完成，再进入下一回合 */
  function autoAction(s, now, pools, rand) {
    const turn = currentTurn(s);
    if (!turn) return { ok: false, state: s };
    let cur = clone(s);
    while (true) {
      const t = currentTurn(cur);
      if (!t || t.step !== turn.step) break;
      const op = t.op;
      const skipPick = t.action === 'pick' && (op.cat === 'dragon' || op.cat === 'spirit') && cur.skipped[t.side][op.cat];
      const id = skipPick ? null : pickAutoId(cur, catPool(pools, op.cat), rand);
      const res = applyAction(cur, t.side, t.action, id, now, pools);
      if (!res.ok) {
        // 该池已空，按跳过多选一步，避免卡死
        if (t.action === 'pick' && (op.cat === 'dragon' || op.cat === 'spirit')) {
          const skipRes = applyAction(cur, t.side, t.action, null, now, pools);
          if (!skipRes.ok) break;
          cur = skipRes.state;
          continue;
        }
        break;
      }
      cur = res.state;
      cur.log.push({ t: now, text: '超时自动完成 ' + opLabel(op) });
    }
    if (cur === s) return { ok: false, state: s };
    cur.version++;
    cur.updatedAt = now;
    return { ok: true, state: cur };
  }

  function handleTimeout(s, now, pools, rand) {
    if (!s.timer.running) return { ok: false, state: s };
    if (s.phase === 'ban' || s.phase === 'pick') return autoAction(s, now, pools, rand);
    if (s.phase === 'deploy') return autoDeploy(s, now);
    return { ok: false, state: s };
  }

  function deployReady(s) {
    const okSide = side => {
      const filled = s.deploy[side].filter(x => x != null);
      const picks = s.pick[side].filter(x => x != null);
      return picks.length > 0 && picks.every(id => filled.includes(id)) && filled.length <= 9;
    };
    return okSide('A') && okSide('B');
  }
  function placeDeploy(s, side, id, index, now) {
    if (s.phase !== 'deploy') return { ok: false, error: '当前不处于布阵阶段', state: s };
    if (side !== 'A' && side !== 'B') return { ok: false, error: '无效阵营', state: s };
    const num = Number(id), idx = Number(index);
    if (!s.pick[side].filter(x => x != null).includes(num)) return { ok: false, error: '该精灵不在己方已选阵容', state: s };
    if (!Number.isInteger(idx) || idx < 0 || idx > 8) return { ok: false, error: '无效格位', state: s };
    const next = clone(s);
    const board = next.deploy[side];
    const old = board.indexOf(num);
    const swap = board[idx];
    if (old >= 0) board[old] = swap == null ? null : swap;
    board[idx] = num;
    next.version++;
    next.updatedAt = now;
    if (deployReady(next)) {
      next.phase = 'done';
      next.timer.running = false;
      next.log.push({ t: now, text: '双方布阵完成，BP 结束' });
    }
    return { ok: true, state: next };
  }
  function autoDeploy(s, now) {
    const next = clone(s);
    for (const side of ['A', 'B']) {
      const board = next.deploy[side];
      const missing = next.pick[side].filter(id => id != null && !board.includes(id));
      let slot = 0;
      for (const id of missing) {
        while (slot < 9 && board[slot] != null) slot++;
        if (slot >= 9) break;
        board[slot++] = id;
      }
    }
    next.phase = 'done';
    next.timer.running = false;
    next.version++;
    next.updatedAt = now;
    next.log.push({ t: now, text: '布阵超时，剩余精灵自动填入' });
    return { ok: true, state: next };
  }

  function remaining(s, now) {
    if (!s.timer.running) return Math.max(0, s.timer.remaining);
    return Math.max(0, Math.ceil((s.timer.deadline - now) / 1000));
  }
  function pause(s, now) {
    if (!s.timer.running) return { ok: false, state: s };
    const next = clone(s);
    next.timer.remaining = remaining(s, now);
    next.timer.running = false;
    next.version++;
    next.updatedAt = now;
    return { ok: true, state: next };
  }
  function resume(s, now) {
    if (s.timer.running || !s.timer.deadline) return { ok: false, state: s };
    const next = clone(s);
    startTimer(next, next.timer.scope, next.timer.remaining, now);
    next.version++;
    next.updatedAt = now;
    return { ok: true, state: next };
  }

  // 计分板：导播判定胜负后加分（side=A/B，delta=+1/-1），不改变 BP 流程
  function score(s, side, delta, now) {
    if (side !== 'A' && side !== 'B') return { ok: false, error: '无效阵营' };
    const d = Number(delta) === -1 ? -1 : 1;
    const next = clone(s);
    next.score = next.score || { A: 0, B: 0 };
    const val = Math.max(0, (Number(next.score[side]) || 0) + d);
    next.score[side] = val;
    next.version++;
    next.updatedAt = now || Date.now();
    return { ok: true, state: next };
  }
  function scoreReset(s, now) {
    const next = clone(s);
    next.score = { A: 0, B: 0 };
    next.version++;
    next.updatedAt = now || Date.now();
    return { ok: true, state: next };
  }

  return {
    ORDER, STEP_DURATION, DEPLOY_DURATION, BAN_SLOTS, PICK_SLOTS, SLOT_LABEL, slotLabel,
    initialState, start, reset, currentTurn, usedIds, isUsed, applyAction,
    autoAction, autoDeploy, handleTimeout, deployReady, placeDeploy,
    remaining, pause, resume, score, scoreReset, clone
  };
});
