/* 跨网房间号与统一端口测试：node server/tests/online.test.js */
'use strict';

const assert = require('assert');
const { createServer, rooms } = require('../server.js');

const server = createServer('unified');

function listen() {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
async function call(port, method, urlPath, body) {
  const res = await fetch('http://127.0.0.1:' + port + urlPath, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  let json = {};
  try { json = await res.json(); } catch (e) { /* 非 JSON */ }
  return { status: res.status, json };
}

(async () => {
  const port = await listen();
  const base = 'http://127.0.0.1:' + port;
  let passed = 0;
  const ok = name => { passed++; console.log('  ✓ ' + name); };

  // 统一端口：/ 导播、/p 选手、/live 直播端
  const d = await fetch(base + '/');
  assert.strictEqual(d.status, 200);
  assert.ok((await d.text()).includes('director.js'));
  const p = await fetch(base + '/p');
  assert.strictEqual(p.status, 200);
  assert.ok((await p.text()).includes('player.js'));
  const lv = await fetch(base + '/live');
  assert.strictEqual(lv.status, 200);
  assert.ok((await lv.text()).includes('live.js'));
  ok('单端口同时提供导播端、选手端与直播端');

  // 建房
  const created = await call(port, 'POST', '/api/room');
  const { code, token: dToken } = created.json;
  ok('导播建房：房间号 ' + code);

  // 错误房间号
  const wrong = await call(port, 'POST', '/api/joinByRoom', { code: '9999', side: 'A' });
  assert.strictEqual(wrong.status, 404);
  ok('不存在的房间号被拒绝');

  // 房间号 + 阵营加入
  const joinA = await call(port, 'POST', '/api/joinByRoom', { code, side: 'A' });
  assert.strictEqual(joinA.status, 200);
  assert.strictEqual(joinA.json.side, 'A');
  const aToken = joinA.json.token;
  const joinB = await call(port, 'POST', '/api/joinByRoom', { code, side: 'B' });
  assert.strictEqual(joinB.status, 200);
  assert.strictEqual(joinB.json.side, 'B');
  assert.notStrictEqual(joinB.json.token, aToken);
  ok('两人凭同一房间号选不同阵营加入');

  // A 席位已被活跃选手占用，第三人抢 A 被拒
  const steal = await call(port, 'POST', '/api/joinByRoom', { code, side: 'A' });
  assert.strictEqual(steal.status, 409);
  ok('活跃席位无法被他人抢占');

  // 刷新重连：带原 token 回到原席位
  const reconnect = await call(port, 'POST', '/api/joinByRoom', { code, side: 'A', token: aToken });
  assert.strictEqual(reconnect.status, 200);
  assert.strictEqual(reconnect.json.token, aToken);
  ok('选手刷新后凭令牌回到原席位');

  // 掉线超时后可接管席位
  rooms.get(code).seats.A.lastSeen = Date.now() - 30000;
  const takeover = await call(port, 'POST', '/api/joinByRoom', { code, side: 'A' });
  assert.strictEqual(takeover.status, 200);
  assert.notStrictEqual(takeover.json.token, aToken);
  ok('席位长时间无活动后允许接管');

  // 用新令牌可正常操作（回合1为 ban 龙尊，需从龙尊池取 ID）
  const newAToken = takeover.json.token;
  const { POOLS } = require('../server.js');
  const dragonId = [...POOLS.dragon][0];
  await call(port, 'POST', '/api/room/' + code + '/control', { token: dToken, cmd: 'start' });
  const act = await call(port, 'POST', '/api/room/' + code + '/action', { token: newAToken, type: 'ban', id: dragonId });
  assert.strictEqual(act.status, 200);
  ok('接管席位后操作生效');

  // 直播端：凭房间号换只读令牌并可读快照
  const v = await call(port, 'GET', '/api/viewer?room=' + code);
  assert.strictEqual(v.status, 200);
  const vState = await call(port, 'GET', '/api/room/' + code + '/state?token=' + v.json.token);
  assert.strictEqual(vState.json.role, 'viewer');
  ok('直播端凭房间号只读接入');

  // info 暴露公网地址字段（即使隧道未启动也返回空串）
  const info = await call(port, 'GET', '/api/info');
  assert.strictEqual(typeof info.json.publicUrl, 'string');
  assert.ok(info.json.onlinePort > 0);
  ok('info 接口返回公网地址与统一端口');

  server.close();
  console.log('\n全部通过：' + passed + ' 项');
  process.exit(0);
})().catch(err => {
  console.error('测试失败：', err);
  process.exit(1);
});
