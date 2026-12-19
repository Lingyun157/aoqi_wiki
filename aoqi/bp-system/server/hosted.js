/* 奥奇 1v1 BP · 公网托管入口
 *
 * 平台托管沙箱只暴露一个 HTTP 端口，并通过 PORT 环境变量注入。
 * 本入口用单端口 unified 模式启动（/ 导播、/p 选手、/live 直播），
 * 本地启动方式（server.js 双端口）保持不变。
 */
'use strict';

const { createServer } = require('./server.js');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const server = createServer('unified');
server.listen(PORT, HOST, () => {
  console.log('奥奇 1v1 BP · 公网托管服务已启动');
  console.log('  监听端口：' + PORT);
  console.log('  导播端 /  选手端 /p  直播端 /live');
});

server.on('error', err => {
  console.error('服务启动失败：' + err.message);
  process.exit(1);
});
