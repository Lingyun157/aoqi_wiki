/* 奥奇 1v1 BP · 跨网启动器
 *
 * 双击 start-online.bat 或运行：node server/online.js
 * 做两件事：
 *   1. 启动单端口服务（导播端 / 选手端共用一个端口）
 *   2. 用本地 cloudflared 开一条免费隧道，把公网地址写入 data/tunnel.json
 *
 * 两位选手在不同局域网、不同城市都能凭房间号进入，无需公网 IP、无需路由器设置。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createServer, ONLINE_PORT } = require('./server.js');

const ROOT = path.resolve(__dirname, '..');
const CF = path.join(ROOT, 'tools', 'cloudflared.exe');
const TUNNEL_FILE = path.join(ROOT, 'data', 'tunnel.json');
const PORT = Number(process.env.BP_ONLINE_PORT || ONLINE_PORT);
const HOST = process.env.BP_HOST || '0.0.0.0';
const TUNNEL_TIMEOUT = 60000;

function writeTunnel(url) {
  fs.mkdirSync(path.dirname(TUNNEL_FILE), { recursive: true });
  fs.writeFileSync(TUNNEL_FILE, JSON.stringify({ url, port: PORT, at: Date.now() }, null, 2));
}

function clearTunnel() {
  try { fs.unlinkSync(TUNNEL_FILE); } catch (e) { /* 文件不存在 */ }
}

function startCloudflare(attempt) {
  const n = attempt || 1;
  if (!fs.existsSync(CF)) {
    console.error('未找到隧道工具：' + CF);
    console.error('请确认 tools/cloudflared.exe 已随项目解压。');
    return null;
  }
  // --no-autoupdate 避免每次联网更新；quick tunnel 无需账号
  const child = spawn(CF, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + PORT], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let buffer = '';
  let got = false;
  let stopped = false;
  const scan = chunk => {
    buffer += chunk.toString();
    const m = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m && !got) {
      got = true;
      const url = m[0];
      writeTunnel(url);
      console.log('');
      console.log('  公网地址：' + url);
      console.log('  导播端：' + url + '/');
      console.log('  选手端：' + url + '/p');
      console.log('  把房间号发给两位选手，他们在选手端输入房间号并选择阵营即可进入。');
      console.log('');
    }
  };
  child.stdout.on('data', scan);
  child.stderr.on('data', scan);
  child.on('exit', code => {
    if (stopped) return;
    clearTunnel();
    if (got) {
      console.error('隧道已断开，正在重新申请...');
      setTimeout(() => { const c = startCloudflare(1); if (c) current = c; }, 2000);
      return;
    }
    // 429 是 Cloudflare 免费隧道限流（出口 IP 被大量申请占用），退避重试
    const limited = /429|provisioning failed/i.test(buffer);
    if (limited && n <= 8 && !process.exitCode) {
      const wait = Math.min(5 * n, 30);
      console.error('公网隧道当前限流，' + wait + ' 秒后重试（第 ' + n + ' 次）...');
      setTimeout(() => { const c = startCloudflare(n + 1); if (c) current = c; }, wait * 1000);
    } else {
      console.error('隧道启动失败（代码 ' + code + '），请检查网络后重启。');
    }
  });
  return child;
}

let current = null; // 当前隧道进程（重试后更新）

function main() {
  clearTunnel();
  const server = createServer('unified');
  server.listen(PORT, HOST, () => {
    console.log('奥奇 1v1 BP · 跨网服务已启动');
    console.log('  本地导播端：http://127.0.0.1:' + PORT + '/');
    console.log('  本地选手端：http://127.0.0.1:' + PORT + '/p');

    // 兜底：已有自己的隧道（frp / ngrok / 花生壳等）时，直接指定公网地址，跳过 cloudflared
    const manual = (process.env.BP_PUBLIC_URL || '').trim();
    if (manual) {
      const url = manual.replace(/\/$/, '');
      writeTunnel(url);
      console.log('  使用指定公网地址：' + url);
      console.log('  导播端：' + url + '/');
      console.log('  选手端：' + url + '/p');
      console.log('  把房间号发给两位选手即可进入。');
      const shutdown = () => server.close(() => process.exit(0));
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    console.log('  正在申请公网隧道（首次可能需要 10-30 秒）...');
    current = startCloudflare();
    // 兜底：超时仍未拿到地址时提示（重试仍在进行，不退出）
    setTimeout(() => {
      if (!fs.existsSync(TUNNEL_FILE)) {
        console.error('仍在尝试申请公网地址，若持续失败请稍后再试（可能是 Cloudflare 限流）。');
      }
    }, TUNNEL_TIMEOUT).unref();
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      if (current) current.kill();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1000).unref();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
  server.on('error', err => {
    console.error('服务启动失败：' + err.message);
    if (err.code === 'EADDRINUSE') console.error('端口 ' + PORT + ' 已被占用，请关闭占用程序或设置 BP_ONLINE_PORT。');
    process.exit(1);
  });
}

main();
