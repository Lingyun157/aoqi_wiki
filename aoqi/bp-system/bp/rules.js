/* 1v1 BP 规则引擎（纯逻辑，可在浏览器与 Node 中共用）
 * 规则：Ban 阶段 A/B 交替各 5 次；Pick 阶段蛇形 A→B→B→A…各 7 次。
 * 阶段：idle → ban → pick → deploy → done
 * 计时：BP 120s、布阵 120s，用绝对 deadline 保证多端显示一致。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BPRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BP_DURATION = 120;
  const DEPLOY_DURATION = 120;
  const BAN_PER_SIDE = 5;
  const PICK_PER_SIDE = 7;
  const PICK_PATTERN = ['A', 'B', 'B', 'A', 'A', 'B', 'B', 'A', 'A', 'B', 'B', 'A', 'A', 'B'];

  function buildOrder() {
    const order = [];
    for (let i = 0; i < BAN_PER_SIDE; i++) {
      order.push({ side: 'A', action: 'ban' });
      order.push({ side: 'B', action: 'ban' });
    }
    for (const side of PICK_PATTERN) order.push({ side, action: 'pick' });
    return order;
  }

  const ORDER = buildOrder();

  function clone(s) {
    return JSON.parse(JSON.stringify(s));
  }

  function initialState() {
    return {
      version: 1,
      phase: 'idle',
      step: 0,
      ban: { A: [], B: [] },
      pick: { A: [], B: [] },
      deploy: { A: Array(9).fill(null), B: Array(9).fill(null) },
      timer: { running: false, deadline: 0, remaining: BP_DURATION, scope: '' },
      log: [],
      updatedAt: 0
    };
  }

  function currentTurn(s) {
    if (s.phase !== 'ban' && s.phase !== 'pick') return null;
    return ORDER[s.step] || null;
  }

  function usedIds(s) {
    return new Set([...s.ban.A, ...s.ban.B, ...s.pick.A, ...s.pick.B].filter(x => x != null));
  }

  function isUsed(s, id) {
    return usedIds(s).has(Number(id));
  }

  function startTimer(s, scope, duration, now) {
    s.timer = {
      running: true,
      deadline: now + duration * 1000,
      remaining: duration,
      scope
    };
  }

  function start(s, now) {
    const next = clone(s);
    next.phase = 'ban';
    next.step = 0;
    next.ban = { A: [], B: [] };
    next.pick = { A: [], B: [] };
    next.deploy = { A: Array(9).fill(null), B: Array(9).fill(null) };
    next.log = [];
    startTimer(next, 'bp', BP_DURATION, now);
    next.version++;
    next.updatedAt = now;
    return { ok: true, state: next };
  }

  function reset(s, now) {
    const next = initialState();
    next.version = (s.version || 0) + 1;
    next.updatedAt = now;
    return { ok: true, state: next };
  }

  function advanceAfterStep(next, now) {
    next.step++;
    if (next.step >= ORDER.length) {
      next.phase = 'deploy';
      startTimer(next, 'deploy', DEPLOY_DURATION, now);
      next.log.push({ t: now, text: 'BP 完成，进入布阵阶段（120s）' });
    } else if (next.phase === 'ban' && ORDER[next.step].action === 'pick') {
      next.phase = 'pick';
    }
  }

  function applyAction(s, side, action, id, now, poolIds) {
    const next = clone(s);
    const turn = currentTurn(next);
    if (!turn) return { ok: false, error: '当前不处于 Ban/Pick 阶段', state: s };
    if (turn.side !== side || turn.action !== action) {
      return { ok: false, error: `现在轮到 ${turn.side} 方${turn.action === 'ban' ? '禁用' : '选择'}`, state: s };
    }
    const num = Number(id);
    if (!Number.isFinite(num)) return { ok: false, error: '无效精灵 ID', state: s };
    if (poolIds && !poolIds.has(num)) return { ok: false, error: '该精灵不在候选池', state: s };
    if (isUsed(next, num)) return { ok: false, error: '该精灵已被禁用或选择', state: s };

    next[action][side].push(num);
    next.log.push({ t: now, text: `${side} 方${action === 'ban' ? '禁用' : '选择'} ${num}` });
    advanceAfterStep(next, now);
    next.version++;
    next.updatedAt = now;
    return { ok: true, state: next };
  }

  function pickAutoId(s, poolIds, rand) {
    const used = usedIds(s);
    const candidates = [...poolIds].filter(id => !used.has(id));
    if (!candidates.length) return null;
    const r = typeof rand === 'function' ? rand() : 0.5;
    return candidates[Math.min(candidates.length - 1, Math.floor(r * candidates.length))];
  }

  function autoAction(s, now, poolIds, rand) {
    const turn = currentTurn(s);
    if (!turn) return { ok: false, state: s };
    const id = pickAutoId(s, poolIds, rand);
    if (id == null) return { ok: false, error: '候选池已空', state: s };
    const res = applyAction(s, turn.side, turn.action, id, now, poolIds);
    if (res.ok) {
      res.state.log.push({ t: now, text: `超时自动${turn.action === 'ban' ? '禁用' : '选择'} ${id}` });
    }
    return res;
  }

  function deployReady(s) {
    const okSide = side => {
      const filled = s.deploy[side].filter(x => x != null);
      const picks = s.pick[side];
      return picks.length > 0 && picks.every(id => filled.includes(id)) && filled.length <= 9;
    };
    return okSide('A') && okSide('B');
  }

  function placeDeploy(s, side, id, index, now) {
    if (s.phase !== 'deploy') return { ok: false, error: '当前不处于布阵阶段', state: s };
    if (side !== 'A' && side !== 'B') return { ok: false, error: '无效阵营', state: s };
    const num = Number(id);
    const idx = Number(index);
    if (!s.pick[side].includes(num)) return { ok: false, error: '该精灵不在己方已选阵容', state: s };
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
      const missing = next.pick[side].filter(id => !board.includes(id));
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

  function handleTimeout(s, now, poolIds, rand) {
    if (!s.timer.running) return { ok: false, state: s };
    if (s.phase === 'ban' || s.phase === 'pick') return autoAction(s, now, poolIds, rand);
    if (s.phase === 'deploy') return autoDeploy(s, now);
    return { ok: false, state: s };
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

  return {
    ORDER, BAN_PER_SIDE, PICK_PER_SIDE, BP_DURATION, DEPLOY_DURATION,
    initialState, start, reset, currentTurn, usedIds, isUsed, applyAction,
    autoAction, autoDeploy, handleTimeout, deployReady, placeDeploy,
    remaining, pause, resume, clone
  };
});
