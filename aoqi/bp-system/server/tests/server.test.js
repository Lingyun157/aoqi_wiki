/* 房间服务器接口测试：node server/tests/server.test.js */
'use strict';

const assert = require('assert');
const http = require('http');
const { createServer } = require('../server.js');

const director = createServer('director');
const player = createServer('player');

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function call(port, method, urlPath, body) {
  const res = await fetch('http://127.0.0.1:' + port + urlPath, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  return { status: res.status, json };
}

function openStream(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath }, res => {
      let buf = '';
      const queue = [];
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buf += chunk;
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          const payload = JSON.parse(part.slice(6));
          const w = waiters.shift();
          if (w) w(payload); else queue.push(payload);
        }
      });
      resolve({
        next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise(r => waiters.push(r))),
        close: () => req.destroy()
      });
    });
    req.on('error', reject);
  });
}

(async () => {
  const dPort = await listen(director);
  const pPort = await listen(player);
  let passed = 0;
  const ok = name => { passed++; console.log('  ✓ ' + name); };

  // 1. 建房
  const created = await call(dPort, 'POST', '/api/room');
  assert.strictEqual(created.status, 200);
  const { code, token: dToken, keys } = created.json;
  assert.match(code, /^\d{4}$/);
  assert.ok(keys.A && keys.B && keys.A !== keys.B);
  assert.strictEqual(created.json.state.phase, 'idle');
  ok('导播建房返回房间码与双方邀请码');

  // 2. 错误邀请码被拒
  const badJoin = await call(pPort, 'POST', '/api/join', { key: 'WRONGKEY' });
  assert.strictEqual(badJoin.status, 404);
  ok('错误邀请码被拒绝');

  // 3. 选手加入
  const joinA = await call(pPort, 'POST', '/api/join', { key: keys.A });
  const joinB = await call(pPort, 'POST', '/api/join', { key: keys.B });
  assert.strictEqual(joinA.status, 200);
  assert.strictEqual(joinB.status, 200);
  assert.strictEqual(joinA.json.side, 'A');
  assert.strictEqual(joinB.json.side, 'B');
  assert.notStrictEqual(joinA.json.token, joinB.json.token);
  const aToken = joinA.json.token;
  const bToken = joinB.json.token;
  ok('A/B 凭各自邀请码加入并各得令牌');

  // 4. 邀请码决定阵营，不能跨阵营
  const cross = await call(pPort, 'POST', '/api/join', { key: keys.B, side: 'A' });
  assert.strictEqual(cross.json.side, 'B');
  ok('邀请码与阵营绑定，无法跨阵营加入');

  // 5. 无令牌不能操作
  const noAuth = await call(pPort, 'POST', '/api/room/' + code + '/action', { type: 'ban', id: 6481 });
  assert.strictEqual(noAuth.status, 401);
  ok('无令牌操作被拒绝');

  // 6. SSE 推送
  const stream = await openStream(dPort, '/api/room/' + code + '/stream?token=' + dToken);
  const first = await stream.next();
  assert.strictEqual(first.room.code, code);
  assert.strictEqual(first.room.joined.A, true);
  ok('SSE 首帧返回房间快照');

  // 7. 双方在线才可开始；建立 A/B 选手 SSE 后导播开始
  const earlyStart = await call(dPort, 'POST', '/api/room/' + code + '/control', { token: dToken, cmd: 'start' });
  assert.strictEqual(earlyStart.status, 400);
  const streamA = await openStream(pPort, '/api/room/' + code + '/stream?token=' + aToken);
  const streamB = await openStream(pPort, '/api/room/' + code + '/stream?token=' + bToken);
  await new Promise(r => setTimeout(r, 100));
  const started = await call(dPort, 'POST', '/api/room/' + code + '/control', { token: dToken, cmd: 'start' });
  assert.strictEqual(started.status, 200);
  assert.strictEqual(started.json.state.phase, 'ban');
  let pushed = await stream.next();
  while (pushed.state.phase !== 'ban') pushed = await stream.next();
  ok('双方在线后导播开始 BP 并实时推送到客户端');

  // 8. 选手不能越权控制
  const illegal = await call(pPort, 'POST', '/api/room/' + code + '/control', { token: aToken, cmd: 'reset' });
  assert.strictEqual(illegal.status, 403);
  ok('选手无法执行导播指令');

  // 9. 非己方回合被拒
  const wrongTurn = await call(pPort, 'POST', '/api/room/' + code + '/action', { token: bToken, type: 'ban', id: 6481 });
  assert.strictEqual(wrongTurn.status, 400);
  ok('非己方回合操作被拒绝');

  // 10. 正常 ban/pick 全流程（走完 17 回合 / 26 个原子操作，三池隔离）
  const pool = require('../../data/characters.json');
  const C = require('../../bp/categories.js');
  const { POOLS } = require('../server.js');
  const byCat = { dragon: [...POOLS.dragon], spirit: [...POOLS.spirit], other: [...POOLS.other] };
  const cursor = { dragon: 0, spirit: 0, other: 0 };
  const order = require('../../bp/rules.js').ORDER;
  for (const turn of order) {
    const tok = turn.side === 'A' ? aToken : bToken;
    for (const op of turn.ops) {
      const arr = byCat[op.cat];
      let done = false;
      while (cursor[op.cat] < arr.length) {
        const id = arr[cursor[op.cat]++];
        const res = await call(pPort, 'POST', '/api/room/' + code + '/action', { token: tok, type: turn.action, id });
        if (res.status === 200) { done = true; break; }
        if (res.status !== 400) throw new Error('意外状态 ' + res.status);
      }
      assert.ok(done, '类别 ' + op.cat + ' 无可用精灵');
      // 选择即入阵：每选一只立即入阵，选几只就布几只
      if (turn.action === 'pick') {
        const cur = (await call(dPort, 'GET', '/api/room/' + code + '/state?token=' + dToken)).json.state;
        const picks = cur.pick[turn.side].filter(x => x != null).length;
        const placed = cur.deploy[turn.side].filter(x => x != null).length;
        assert.strictEqual(placed, picks, 'BP 进行中阵型数量应与已选数量一致');
      }
    }
  }
  const afterBp = await call(dPort, 'GET', '/api/room/' + code + '/state?token=' + dToken);
  assert.strictEqual(afterBp.json.state.phase, 'done');
  assert.strictEqual(afterBp.json.state.pick.A.filter(x => x != null).length, 7);
  assert.strictEqual(afterBp.json.state.pick.B.filter(x => x != null).length, 7);
  assert.strictEqual(afterBp.json.state.deploy.A.filter(x => x != null).length, 7);
  assert.strictEqual(afterBp.json.state.deploy.B.filter(x => x != null).length, 7);
  ok('17 回合 BP 走完直接结束，已选精灵全部自动入阵');

  // 11. 阵型调整：不能放对方精灵
  const wrongPet = await call(pPort, 'POST', '/api/room/' + code + '/deploy', {
    token: aToken, id: afterBp.json.state.pick.B[0], index: 0
  });
  assert.strictEqual(wrongPet.status, 400);
  ok('不能把对方精灵放进己方阵型');

  // 12. 选手可随时调整己方阵型，双方实时同步
  const firstA = afterBp.json.state.deploy.A[0];
  const moved = await call(pPort, 'POST', '/api/room/' + code + '/deploy', { token: aToken, id: firstA, index: 8 });
  assert.strictEqual(moved.status, 200);
  assert.strictEqual(moved.json.state.deploy.A[8], firstA);
  const bView = await call(pPort, 'GET', '/api/room/' + code + '/state?token=' + bToken);
  assert.strictEqual(bView.json.state.deploy.A[8], firstA, '对方应实时看到 A 方阵型调整');
  ok('选手调整己方阵型后双方实时同步');

  // 13. 重置后可再来一局，席位保留
  const reset = await call(dPort, 'POST', '/api/room/' + code + '/control', { token: dToken, cmd: 'reset' });
  assert.strictEqual(reset.json.state.phase, 'idle');
  const rejoin = await call(pPort, 'POST', '/api/join', { key: keys.A });
  assert.strictEqual(rejoin.json.token, aToken);
  ok('重置后选手凭邀请码回到原席位');

  // 14. 过期房间
  const gone = await call(pPort, 'POST', '/api/join', { key: 'ABCD1234' });
  assert.strictEqual(gone.status, 404);
  ok('不存在的房间返回 404');

  // 15. 静态页面
  const page = await fetch('http://127.0.0.1:' + dPort + '/');
  assert.strictEqual(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('director.js'));
  const playerPage = await fetch('http://127.0.0.1:' + pPort + '/');
  assert.ok((await playerPage.text()).includes('player.js'));
  ok('两个端口分别提供导播端与选手端页面');

  // 16. 超时由服务端逐回合推进，留空不选也不入阵（选手端掉线亦不影响）
  const { rooms } = require('../server.js');
  await call(dPort, 'POST', '/api/room/' + code + '/control', { token: dToken, cmd: 'start' });
  assert.strictEqual(rooms.get(code).state.step, 0);
  for (let i = 0; i < 30 && rooms.get(code).state.phase !== 'done'; i++) {
    rooms.get(code).state.timer.deadline = Date.now() - 1;
    await new Promise(r => setTimeout(r, 300));
  }
  const afterTimeout = await call(dPort, 'GET', '/api/room/' + code + '/state?token=' + dToken);
  assert.strictEqual(afterTimeout.json.state.phase, 'done');
  assert.strictEqual(afterTimeout.json.state.pick.A.filter(x => x != null).length, 0);
  assert.strictEqual(afterTimeout.json.state.pick.B.filter(x => x != null).length, 0);
  assert.strictEqual(afterTimeout.json.state.deploy.A.filter(x => x != null).length, 0);
  assert.strictEqual(afterTimeout.json.state.deploy.B.filter(x => x != null).length, 0);
  ok('BP 计时到期后由服务端逐回合留空推进并直接结束，不自动补选');

  // 18. 导播端实时收到选手加入/在线状态（回归：此前界面无逐席显示）
  const live = await call(dPort, 'POST', '/api/room');
  const liveStream = await openStream(dPort, '/api/room/' + live.json.code + '/stream?token=' + live.json.token);
  const snap0 = await liveStream.next();
  assert.strictEqual(snap0.room.joined.A, false);
  const liveJoin = await call(dPort, 'POST', '/api/joinByRoom', { code: live.json.code, side: 'A' });
  const snap1 = await liveStream.next();
  assert.strictEqual(snap1.room.joined.A, true);
  assert.strictEqual(snap1.room.online.A, false); // 只加入、尚未打开选手 SSE
  ok('导播 SSE 实时收到选手 A 加入状态');

  // 沿用同一令牌建连，避免防抢位拒绝；close 时 broadcast 会通知导播端下线
  const playerStream = await openStream(pPort, '/api/room/' + live.json.code + '/stream?token=' + liveJoin.json.token);
  const snap2 = await liveStream.next();
  assert.strictEqual(snap2.room.online.A, true);
  ok('导播 SSE 实时收到选手上线状态');
  playerStream.close();
  liveStream.close();

  // 19. 直播端：凭房间号换只读令牌，可读快照但不可写
  const lr = await call(dPort, 'POST', '/api/room');
  const v = await call(dPort, 'GET', '/api/viewer?room=' + lr.json.code);
  assert.strictEqual(v.status, 200);
  assert.strictEqual(v.json.token, lr.json.viewerToken);
  ok('直播端凭房间号换取只读令牌');

  const vState = await call(dPort, 'GET', '/api/room/' + lr.json.code + '/state?token=' + v.json.token);
  assert.strictEqual(vState.status, 200);
  assert.strictEqual(vState.json.role, 'viewer');
  assert.ok(vState.json.state);
  ok('直播端可读取房间快照');

  const vControl = await call(dPort, 'POST', '/api/room/' + lr.json.code + '/control', { token: v.json.token, cmd: 'start' });
  assert.strictEqual(vControl.status, 403);
  const vAction = await call(dPort, 'POST', '/api/room/' + lr.json.code + '/action', { token: v.json.token, type: 'ban', id: 6481 });
  assert.strictEqual(vAction.status, 403);
  ok('直播端无法执行导播/选手操作（只读）');

  const badViewer = await call(dPort, 'GET', '/api/viewer?room=0000');
  assert.strictEqual(badViewer.status, 404);
  ok('无效房间号无法换取直播令牌');

  // 20. 龙尊出场动画素材探测与倒计时冻结
  const S = require('../server.js');
  const R = require('../../bp/rules.js');
  assert.strictEqual(S.hasDragonIntro(6591), true, '6591 有专属动画素材');
  assert.strictEqual(S.hasDragonIntro(6645), false, '6645 无专属动画素材');
  assert.strictEqual(R.INTRO_PAUSE_MS, 2440);
  {
    const rr = await call(dPort, 'POST', '/api/room');
    const rc = rr.json.code, rd = rr.json.token;
    const rA = await call(dPort, 'POST', '/api/joinByRoom', { code: rc, side: 'A' });
    const rB = await call(dPort, 'POST', '/api/joinByRoom', { code: rc, side: 'B' });
    const sA = await openStream(dPort, '/api/room/' + rc + '/stream?token=' + rA.json.token);
    const sB = await openStream(dPort, '/api/room/' + rc + '/stream?token=' + rB.json.token);
    assert.strictEqual((await call(dPort, 'POST', '/api/room/' + rc + '/control', { token: rd, cmd: 'start' })).status, 200);
    const ds = [...POOLS.dragon].filter(x => x !== 6591 && x !== 6645);
    const ss = [...POOLS.spirit];
    const seq = [
      ['A','ban',ds[0]], ['B','ban',ds[1]], ['B','ban',ds[2]],
      ['A','ban',ds[3]], ['A','ban',ss[0]], ['B','ban',ss[1]]
    ];
    for (const [side, type, id] of seq) {
      const tok = side === 'A' ? rA.json.token : rB.json.token;
      assert.strictEqual((await call(pPort, 'POST', '/api/room/' + rc + '/action', { token: tok, type, id })).status, 200);
    }
    const res = await call(pPort, 'POST', '/api/room/' + rc + '/action', {
      token: rA.json.token, type: 'pick', id: 6591
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.state.pick.A[0], 6591);
    const tm = res.json.state.timer;
    assert.strictEqual(tm.pausedRemaining, 60, '暂停时应冻结当前整秒数');
    assert.ok(tm.pausedUntil > Date.now(), '动画期间截止时间处于暂停窗口');
    assert.strictEqual(tm.deadline, tm.pausedUntil + 60000, '倒计时截止时间整体后移 2.44s');
    assert.strictEqual(R.remaining(res.json.state, tm.pausedUntil - 500), 60, '动画中倒计时不减');
    assert.strictEqual(R.remaining(res.json.state, tm.pausedUntil + 1500), 59, '动画后从冻结值继续');
    sA.close(); sB.close();
  }
  ok('龙尊动画播放期间服务端冻结倒计时并顺延截止时间');

  stream.close();
  director.close();
  player.close();
  console.log('\n全部通过：' + passed + ' 项');
  process.exit(0);
})().catch(err => {
  console.error('测试失败：', err);
  process.exit(1);
});
