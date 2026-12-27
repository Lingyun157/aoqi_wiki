/* 奥奇 1v1 BP · 房间服务器（零依赖，Node 内置 http + SSE）
 *
 * 两种启动方式：
 *   本地局域网：node server/server.js
 *     导播端 http://<导播IP>:8765/   选手端 http://<导播IP>:8766/
 *   跨网公网：node server/online.js （自动开 Cloudflare 隧道）
 *     导播端与选手端共用一条公网地址，凭 4 位房间号进入
 *
 * 服务端是唯一权威：规则由 rules.js 在服务端推进，超时也由服务端判定，
 * 客户端只负责渲染与提交操作，任何一台电脑掉线都不会影响比赛。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const R = require('../bp/rules.js');
const C = require('../bp/categories.js');

const ROOT = path.resolve(__dirname, '..');
const DIRECTOR_PORT = Number(process.env.BP_DIRECTOR_PORT || 8765);
const PLAYER_PORT = Number(process.env.BP_PLAYER_PORT || 8766);
const HOST = process.env.BP_HOST || '0.0.0.0';
const ONLINE_PORT = Number(process.env.BP_ONLINE_PORT || 8767);
const ROOM_TTL = 6 * 60 * 60 * 1000;
const TUNNEL_FILE = path.join(ROOT, 'data', 'tunnel.json');

const pool = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'characters.json'), 'utf8'));
const POOL_IDS = new Set(pool.map(c => c.id));
// 三池：龙尊 / 通灵 / 其他，BP 按步骤类别校验
const POOLS = C.buildPools(pool);

/* 龙尊专属出场动画素材探测：与直播端 introCandidates 保持同一优先级与有效阈值 */
const INTRO_DIR = path.join(ROOT, 'assets', 'dragon-intro');
const INTRO_EXTS = ['webp', 'webm', 'mp4', 'gif'];
function hasDragonIntro(id) {
  const num = Number(id);
  if (!Number.isFinite(num)) return false;
  const names = [];
  for (const e of INTRO_EXTS) names.push(num + '.' + e);
  for (const e of INTRO_EXTS) names.push('dragon-intro.' + e);
  return names.some(n => {
    try {
      const st = fs.statSync(path.join(INTRO_DIR, n));
      return st.isFile() && st.size >= 100;
    } catch (e) { return false; }
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4'
};

/* ---------- 房间 ---------- */
const rooms = new Map();

function newToken() { return crypto.randomBytes(16).toString('hex'); }
function newKey() { return crypto.randomBytes(4).toString('hex').toUpperCase(); }

function makeCode() {
  for (;;) {
    const code = String(crypto.randomInt(1000, 10000));
    if (!rooms.has(code)) return code;
  }
}

function createRoom() {
  const code = makeCode();
  const room = {
    code,
    state: R.initialState(),
    directorToken: newToken(),
    // 直播端只读令牌：凭它可订阅房间快照，但无法执行任何操作
    viewerToken: newToken(),
    // 席位在建房时就生成邀请码，导播可立即把两条链接发给两位选手
    seats: {
      A: { key: newKey(), token: null, lastSeen: 0 },
      B: { key: newKey(), token: null, lastSeen: 0 }
    },
    clients: new Set(),
    touchedAt: Date.now()
  };
  rooms.set(code, room);
  return room;
}

function publicRoom(room) {
  const online = { A: false, B: false };
  for (const c of room.clients) {
    if (c.role === 'player' && c.side) online[c.side] = true;
  }
  return {
    code: room.code,
    joined: { A: !!room.seats.A.token, B: !!room.seats.B.token },
    online,
    serverTime: Date.now()
  };
}

/* 公网地址由 online.js 启动隧道后写入 data/tunnel.json */
function tunnelUrl() {
  try {
    const t = JSON.parse(fs.readFileSync(TUNNEL_FILE, 'utf8'));
    return t && t.url ? t.url : '';
  } catch (e) { return ''; }
}

function roleOf(room, token) {
  if (!token) return null;
  if (token === room.directorToken) return { role: 'director' };
  if (token === room.viewerToken) return { role: 'viewer' };
  for (const side of ['A', 'B']) {
    const seat = room.seats[side];
    if (seat.token && seat.token === token) {
      seat.lastSeen = Date.now(); // 活跃标记，用于防抢位
      return { role: 'player', side };
    }
  }
  return null;
}

function snapshot(room) {
  return { room: publicRoom(room), state: room.state };
}

function broadcast(room, except) {
  const payload = 'data: ' + JSON.stringify(snapshot(room)) + '\n\n';
  for (const client of room.clients) {
    if (client === except) continue;
    try { client.res.write(payload); } catch (e) { room.clients.delete(client); }
  }
}

/* 服务端推进：计时到期统一处理，客户端不需要各自判断。
 * BP 超时 → 当前回合直接不选/不禁用（留空）并进入下一回合计时；
 * 选择即入阵，17 回合结束直接进入 done，无独立布阵阶段。 */
function tick() {
  const now = Date.now();
  for (const room of rooms.values()) {
    const s = room.state;
    if (s.timer && s.timer.running && now >= s.timer.deadline) {
      const r = R.handleTimeout(s, now, POOLS, Math.random);
      if (r.ok && r.state !== s) { room.state = r.state; room.touchedAt = now; broadcast(room); }
    }
    if (now - room.touchedAt > ROOM_TTL && room.clients.size === 0) rooms.delete(room.code);
  }
}
const ticker = setInterval(tick, 250);
ticker.unref();

/* ---------- 规则操作 ---------- */
function applyControl(room, cmd, now) {
  const s = room.state;
  if (cmd === 'start') {
    if (s.phase !== 'idle') return { ok: false, error: '比赛已经开始' };
    const online = publicRoom(room).online;
    if (!online.A || !online.B) return { ok: false, error: 'A、B 两位选手都在线就位后才能开始' };
    return R.start(s, now);
  }
  if (cmd === 'pause') return R.pause(s, now);
  if (cmd === 'resume') return R.resume(s, now);
  if (cmd === 'reset') return R.reset(s, now);
  // 计分板：导播判定胜负后加分（仅导播 token 可调用 control 接口）
  if (cmd === 'scoreA') return R.score(s, 'A', 1, now);
  if (cmd === 'scoreB') return R.score(s, 'B', 1, now);
  if (cmd === 'scoreMinusA') return R.score(s, 'A', -1, now);
  if (cmd === 'scoreMinusB') return R.score(s, 'B', -1, now);
  if (cmd === 'scoreReset') return R.scoreReset(s, now);
  if (cmd === 'skip') {
    if (s.phase !== 'ban' && s.phase !== 'pick') return { ok: false, error: '当前不在 BP 阶段' };
    return R.handleTimeout(s, now, POOLS, Math.random);
  }
  if (cmd === 'toDeploy') {
    if (s.phase !== 'ban' && s.phase !== 'pick') return { ok: false, error: '当前不在 BP 阶段' };
    let cur = s;
    while (R.currentTurn(cur)) {
      const r = R.autoAction(cur, now);
      if (!r.ok) break;
      cur = r.state;
    }
    return { ok: true, state: cur };
  }
  return { ok: false, error: '未知指令' };
}

/* ---------- HTTP 工具 ---------- */
function sendJSON(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 64 * 1024) { reject(new Error('请求体过大')); req.destroy(); }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, relPath) {
  const file = path.normalize(path.join(ROOT, relPath));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      // HTML/JS/CSS 不缓存：部署或改版后用户刷新即见最新界面，避免旧版残留
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(file).pipe(res);
  });
}

function allAddresses() {
  const all = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) all.push(item.address);
    }
  }
  return all;
}

/* 首选「对外出网」的那块网卡地址，虚拟网卡（WSL / VMware）排后面 */
function lanAddresses() {
  const all = allAddresses();
  return new Promise(resolve => {
    let done = false;
    const finish = primary => resolve({ primary, all: [primary, ...all.filter(a => a !== primary)] });
    try {
      const dgram = require('dgram');
      const sock = dgram.createSocket('udp4');
      sock.on('error', () => { sock.close(); if (!done) { done = true; finish(all[0] || ''); } });
      sock.connect(53, '223.5.5.5', () => {
        const addr = sock.address().address;
        sock.close();
        if (!done) { done = true; finish(all.includes(addr) ? addr : (all[0] || '')); }
      });
      setTimeout(() => { if (!done) { done = true; finish(all[0] || ''); } }, 300);
    } catch (e) {
      if (!done) { done = true; finish(all[0] || ''); }
    }
  });
}

/* ---------- 路由 ---------- */
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api','room',code,action]
  const now = Date.now();
  const body = req.method === 'POST' ? await readBody(req) : {};
  const token = body.token || url.searchParams.get('token') || '';

  if (parts[1] === 'info' && req.method === 'GET') {
    const lan = await lanAddresses();
    return sendJSON(res, 200, {
      primaryIp: lan.primary,
      lanIps: lan.all,
      directorPort: DIRECTOR_PORT,
      playerPort: PLAYER_PORT,
      onlinePort: ONLINE_PORT,
      publicUrl: tunnelUrl()
    });
  }

  // 直播端凭房间号换取只读令牌（只读，不影响房间安全）
  if (parts[1] === 'viewer' && req.method === 'GET') {
    const code = String(url.searchParams.get('room') || '').trim();
    const room = rooms.get(code);
    if (!room) return sendJSON(res, 404, { error: '房间号不存在或已过期' });
    return sendJSON(res, 200, { code: room.code, token: room.viewerToken });
  }

  if (parts[1] === 'room' && parts.length === 2 && req.method === 'POST') {
    const room = createRoom();
    return sendJSON(res, 200, {
      code: room.code,
      token: room.directorToken,
      viewerToken: room.viewerToken,
      keys: { A: room.seats.A.key, B: room.seats.B.key },
      ...snapshot(room)
    });
  }

  // 选手凭「房间号 + 阵营」加入（跨网场景：一个房间号发给两人，各自选边）
  if (parts[1] === 'joinByRoom' && req.method === 'POST') {
    const code = String(body.code || '').trim();
    const side = body.side === 'B' ? 'B' : body.side === 'A' ? 'A' : null;
    if (!code || !side) return sendJSON(res, 400, { error: '缺少房间号或阵营' });
    const room = rooms.get(code);
    if (!room) return sendJSON(res, 404, { error: '房间号不存在或已过期' });
    const seat = room.seats[side];
    // 席位已被占用且最近 20 秒仍活跃：拒绝抢位；否则视为旧连接失效，允许接管
    if (seat.token && now - seat.lastSeen < 20000 && body.token !== seat.token) {
      return sendJSON(res, 409, { error: side + ' 方席位已有人，请确认是否选错阵营' });
    }
    seat.token = body.token && body.token === seat.token ? seat.token : newToken();
    seat.lastSeen = now;
    room.touchedAt = now;
    broadcast(room);
    return sendJSON(res, 200, { code: room.code, side, token: seat.token, ...snapshot(room) });
  }

  // 选手只需凭邀请码加入：服务端按邀请码定位房间与阵营
  if (parts[1] === 'join' && req.method === 'POST') {
    const key = String(body.key || '').toUpperCase();
    const room = [...rooms.values()].find(r => r.seats.A.key === key || r.seats.B.key === key);
    if (!room) return sendJSON(res, 404, { error: '邀请码无效或房间已结束' });
    const side = room.seats.A.key === key ? 'A' : 'B';
    const seat = room.seats[side];
    if (!seat.token) seat.token = newToken();
    seat.lastSeen = now;
    room.touchedAt = now;
    broadcast(room);
    return sendJSON(res, 200, { code: room.code, side, token: seat.token, ...snapshot(room) });
  }

  if (parts[1] !== 'room' || !parts[2]) return sendJSON(res, 404, { error: '接口不存在' });
  const room = rooms.get(parts[2]);
  if (!room) return sendJSON(res, 404, { error: '房间不存在或已过期' });
  const action = parts[3] || '';
  room.touchedAt = now;

  if (action === 'join' && req.method === 'POST') {
    const key = String(body.key || '').toUpperCase();
    const side = ['A', 'B'].find(s => room.seats[s].key === key);
    if (!side) return sendJSON(res, 403, { error: '邀请码无效' });
    const seat = room.seats[side];
    if (!seat.token) seat.token = newToken();
    broadcast(room);
    return sendJSON(res, 200, { code: room.code, side, token: seat.token, ...snapshot(room) });
  }

  const who = roleOf(room, token);
  if (!who) return sendJSON(res, 401, { error: '身份无效，请重新进入房间' });

  if (action === 'state' && req.method === 'GET') {
    const extra = who.role === 'director'
      ? { keys: { A: room.seats.A.key, B: room.seats.B.key }, viewerToken: room.viewerToken }
      : {};
    return sendJSON(res, 200, { role: who.role, side: who.side || null, ...extra, ...snapshot(room) });
  }

  if (action === 'stream' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write('data: ' + JSON.stringify(snapshot(room)) + '\n\n');
    const client = { res, role: who.role, side: who.side || null };
    room.clients.add(client);
    // 选手上线/掉线会改变在线状态，通知其他人（不含自己，避免首帧重复）
    broadcast(room, client);
    // 隧道/代理会回收空闲长连接，心跳注释帧保活（EventSource 会忽略冒号开头的行）
    const beat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (e) { clearInterval(beat); }
    }, 15000);
    req.on('close', () => {
      clearInterval(beat);
      room.clients.delete(client);
      broadcast(room);
    });
    return;
  }

  if (req.method !== 'POST') return sendJSON(res, 405, { error: '不支持的请求方法' });

  if (action === 'control') {
    if (who.role !== 'director') return sendJSON(res, 403, { error: '只有导播可以操作' });
    const result = applyControl(room, body.cmd, now);
    if (!result.ok) return sendJSON(res, 400, { error: result.error });
    room.state = result.state;
    broadcast(room);
    return sendJSON(res, 200, snapshot(room));
  }

  if (action === 'action' || action === 'deploy') {
    if (who.role !== 'player') return sendJSON(res, 403, { error: '只有选手可以操作' });
    const result = action === 'action'
      ? R.applyAction(room.state, who.side, body.type, body.id, now, POOLS)
      : R.placeDeploy(room.state, who.side, body.id, body.index, now);
    if (!result.ok) return sendJSON(res, 400, { error: result.error });
    room.state = result.state;
    // 龙尊专属出场动画播放期间冻结倒计时，服务端权威暂停，三端显示一致
    if (action === 'action' && body.type === 'pick' && body.id != null &&
        POOLS.dragon.has(Number(body.id)) && hasDragonIntro(body.id)) {
      room.state = R.pauseIntro(room.state, now, R.INTRO_PAUSE_MS);
    }
    broadcast(room);
    return sendJSON(res, 200, snapshot(room));
  }

  return sendJSON(res, 404, { error: '接口不存在' });
}

function createServer(kind) {
  const unified = kind === 'unified';
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url).catch(err => sendJSON(res, 400, { error: err.message || '请求处理失败' }));
      return;
    }
    // 统一端口：/ 为导播端，/p 为选手端（跨网时只暴露一个公网地址）
    if (unified) {
      if (['/p', '/player', '/player.html'].includes(url.pathname)) {
        res.writeHead(302, { Location: '/bp/player.html' + url.search });
        return res.end();
      }
      if (['/live', '/l', '/live.html'].includes(url.pathname)) {
        res.writeHead(302, { Location: '/bp/live.html' + url.search });
        return res.end();
      }
      if (['/', '/index.html', '/d', '/director'].includes(url.pathname)) {
        res.writeHead(302, { Location: '/bp/director.html' + url.search });
        return res.end();
      }
    } else {
      if (url.pathname === '/live' || url.pathname === '/l' || url.pathname === '/live.html') {
        res.writeHead(302, { Location: '/bp/live.html' + url.search });
        return res.end();
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        // 跳到真实页面路径，保证页面内的相对资源（样式、脚本、图标）能正确解析
        res.writeHead(302, { Location: '/bp/' + (kind === 'director' ? 'director.html' : 'player.html') + url.search });
        return res.end();
      }
    }
    serveStatic(res, decodeURIComponent(url.pathname));
  });
}

if (require.main === module) {
  const director = createServer('director');
  const player = createServer('player');
  director.listen(DIRECTOR_PORT, HOST, () => {
    player.listen(PLAYER_PORT, HOST, async () => {
      const lan = await lanAddresses();
      console.log('奥奇 1v1 BP 房间服务已启动');
      console.log('  导播端  http://127.0.0.1:' + DIRECTOR_PORT + '/');
      console.log('  选手端  http://127.0.0.1:' + PLAYER_PORT + '/');
      console.log('  直播端  http://127.0.0.1:' + DIRECTOR_PORT + '/live（导播端内可复制链接）');
      if (lan.primary) {
        console.log('  局域网  导播 http://' + lan.primary + ':' + DIRECTOR_PORT + '/   选手 http://' + lan.primary + ':' + PLAYER_PORT + '/');
      }
      for (const ip of lan.all.slice(1)) {
        console.log('  其它网卡  ' + ip);
      }
      console.log('按 Ctrl+C 结束服务');
    });
  });
}

module.exports = { createServer, rooms, snapshot, applyControl, POOL_IDS, POOLS, hasDragonIntro, ticker, tunnelUrl, ONLINE_PORT };
