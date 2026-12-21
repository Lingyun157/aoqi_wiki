/* 奥奇 1v1 BP · 导播端 */
(function () {
  'use strict';

  const { createApp, ref, computed, onMounted } = Vue;
  const BP = window.BP;
  const R = BP.R;
  const STORE = 'aoqi_bp_director';

  createApp({
    setup() {
      const state = ref(R.initialState());
      const room = ref({ code: '', joined: { A: false, B: false } });
      const keys = ref({ A: '', B: '' });
      const token = ref('');
      const viewerToken = ref('');
      const host = ref({ primaryIp: '', lanIps: [], playerPort: 8766, publicUrl: '' });
      const clockSec = ref(0);
      const toast = ref('');
      const clock = BP.makeClock();
      let link = null;
      let toastTimer = null;

      const running = computed(() => !!state.value.timer && state.value.timer.running);
      const canAct = computed(() => state.value.phase === 'ban' || state.value.phase === 'pick');
      const canPause = computed(() => !['idle', 'done'].includes(state.value.phase));
      const isDeploy = computed(() => state.value.phase === 'deploy' || state.value.phase === 'done');
      const urgent = computed(() => running.value && clockSec.value <= 20);
      const clockText = computed(() => BP.fmtClock(clockSec.value));
      const turn = computed(() => R.currentTurn(state.value));
      function icon(c) { return c && c.icon ? '../assets/icons/' + c.icon : ''; }
      // 当前回合当前槽位高亮：turn.op.slot 与 side/action 匹配
      function isHot(side, action, slot) {
        const t = turn.value;
        return !!t && t.side === side && t.action === action && !!t.op && t.op.slot === slot;
      }
      // 三类槽位分组（扁平数组下标：龙尊0/1，通灵2，其他3/4/5/6）
      const pickGroups = [
        { key: 'dragon', label: '龙尊', slots: [0, 1] },
        { key: 'spirit', label: '通灵', slots: [2] },
        { key: 'other', label: '其他', slots: [3, 4, 5, 6] }
      ];
      const banGroups = [
        { key: 'dragon', label: '龙尊', slots: [0, 1] },
        { key: 'spirit', label: '通灵', slots: [2] },
        { key: 'other', label: '其他', slots: [3, 4, 5] }
      ];
      function arrCount(arr) { return (arr || []).filter(x => x != null).length; }
      function pickCount(side) { return arrCount(state.value.pick[side]); }
      function banCount(side) { return arrCount(state.value.ban[side]); }
      // 回合/步骤文案
      function opText(t) {
        if (!t) return '';
        return (t.side === 'A' ? '左' : '右') + '方' + (t.action === 'ban' ? '禁用' : '选择') + ' ' + (t.op ? R.slotLabel(t.op.cat, t.op.slot) : '');
      }
      // 席位实时状态：SSE 与轮询都会刷新 room，这里只做读取
      const joined = computed(() => {
        const j = (room.value && room.value.joined) || {};
        return { A: !!j.A, B: !!j.B };
      });
      function isOnline(side) {
        const o = (room.value && room.value.online) || {};
        return !!o[side];
      }
      // 双方选手都已加入并在线连接时，导播才允许开始
      const bothReady = computed(() => joined.value.A && joined.value.B && isOnline('A') && isOnline('B'));
      function seatText(side) {
        if (isOnline(side)) return '已加入';
        if (joined.value[side]) return '已离开';
        return '等待中';
      }
      const statusText = computed(() => {
        const p = state.value.phase;
        if (p === 'idle') {
          const j = joined.value;
          if (!j.A && !j.B) return '等待两位选手加入';
          if (!j.A) return 'A 方尚未加入 · B 方已就位';
          if (!j.B) return 'B 方尚未加入 · A 方已就位';
          if (!isOnline('A') || !isOnline('B')) return '选手未在线 · 等待连接后开始';
          return '双方已就位 · 等待开始';
        }
        if (p === 'done') return 'BP 已结束';
        if (p === 'deploy') return '布阵中';
        const t = turn.value;
        if (!t) return '';
        return opText(t) + ' · 回合 ' + (state.value.step + 1) + ' / 17';
      });
      const phaseLabel = computed(() => {
        const p = state.value.phase;
        if (p === 'idle') return '准备阶段';
        if (p === 'ban') return '禁用阶段';
        if (p === 'pick') return '选择阶段';
        if (p === 'deploy') return '布阵阶段';
        if (p === 'done') return '已完成';
        return String(p).toUpperCase();
      });
      const acting = computed(() => {
        const p = state.value.phase;
        if (p !== 'ban' && p !== 'pick') return '';
        const t = turn.value;
        return t ? t.side : '';
      });
      const stepText = computed(() => {
        const p = state.value.phase;
        if (p === 'idle' || p === 'done') return '';
        if (p === 'deploy') return '布阵 · 120s';
        return '回合 ' + (state.value.step + 1) + ' / 17';
      });
      const feed = computed(() => state.value.log.slice(-12).reverse().map(l => {
        const d = new Date(l.t);
        const time = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
        // 日志里记录的是精灵 ID，展示时换成名字
        const text = String(l.text).replace(/\b(\d{3,5})\b/g, (m, id) => (BP.CHAR[id] ? BP.CHAR[id].displayName : m));
        return time + '  ' + text;
      }));

      function at(arr, i) {
        const id = arr[i];
        return id != null ? BP.CHAR[id] : null;
      }

      function say(msg) {
        toast.value = msg;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toast.value = ''; }, 2200);
      }

      function apply(data) {
        if (!data || !data.state) return;
        state.value = data.state;
        room.value = data.room;
        if (data.viewerToken) viewerToken.value = data.viewerToken;
        clock.sync(data.room && data.room.serverTime);
        clockSec.value = clock.remaining(data.state);
      }

      // 跨网：与导播端共用一条公网地址，选手端在 /p；本地：仍用选手端口
      function playerBase() {
        const pub = (host.value.publicUrl || '').replace(/\/$/, '');
        if (pub) return pub + '/p';
        // 通过公网域名访问时，直接用当前来源，保证两端同一地址
        const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
        if (!local) return location.origin + '/p';
        // 本机访问：局域网用选手端口
        const ip = host.value.primaryIp || location.hostname;
        return 'http://' + ip + ':' + host.value.playerPort + '/';
      }
      function inviteUrl(side) {
        return playerBase() + '?room=' + room.value.code + '&side=' + side;
      }

      function liveBase() {
        const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
        // 公网/局域网：与导播同源；本机：用导播端口
        if (!local) return location.origin + '/live';
        return location.protocol + '//' + location.hostname + ':' + location.port + '/live';
      }
      function liveUrl() {
        return liveBase() + '?room=' + room.value.code;
      }
      async function copyLive() {
        const url = liveUrl();
        try {
          await navigator.clipboard.writeText(url);
          say('直播端链接已复制');
        } catch (e) {
          say(url);
        }
      }
      function openLive() {
        window.open(liveUrl(), '_blank');
      }

      async function copyInvite(side) {
        const url = inviteUrl(side);
        try {
          await navigator.clipboard.writeText(url);
          say(side + ' 方链接已复制');
        } catch (e) {
          say(url);
        }
      }

      async function control(cmd) {
        try {
          apply(await BP.sendControl(room.value.code, token.value, cmd));
        } catch (e) {
          say(e.message);
        }
      }

      async function refreshHost() {
        try {
          const info = await BP.roomInfo();
          // 隧道地址拿到后就不覆盖，避免偶发失败把正确地址清空
          if (info.publicUrl || !host.value.publicUrl) host.value = info;
        } catch (e) { /* 用上一次结果兜底 */ }
      }

      async function boot() {
        await refreshHost();

        const params = new URLSearchParams(location.search);
        let saved = null;
        try { saved = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch (e) { saved = null; }
        // 链接里带房间与令牌时优先使用（导播换浏览器或误关页面后可直接恢复）
        if (params.get('room') && params.get('token')) {
          saved = { code: params.get('room'), token: params.get('token'), keys: { A: params.get('ka') || '', B: params.get('kb') || '' } };
        }

        if (saved && saved.code && saved.token) {
          try {
            const data = await fetch('/api/room/' + saved.code + '/state?token=' + encodeURIComponent(saved.token));
            if (data.ok) {
              const json = await data.json();
              token.value = saved.token;
              keys.value = json.keys || saved.keys || { A: '', B: '' };
              apply(json);
              link = BP.connect(saved.code, saved.token, apply, null);
              return;
            }
          } catch (e) { /* 房间失效，重新建房 */ }
        }

        const created = await BP.createRoom();
        token.value = created.token;
        keys.value = created.keys;
        apply(created);
        sessionStorage.setItem(STORE, JSON.stringify({ code: created.code, token: created.token, keys: created.keys }));
        link = BP.connect(created.code, created.token, apply, null);
      }

      onMounted(() => {
        boot().catch(e => say(e.message));
        setInterval(() => { clockSec.value = clock.remaining(state.value); }, 250);
        // 隧道地址在启动后几秒才就绪，持续刷新直到拿到公网地址
        let tries = 0;
        const hostTimer = setInterval(async () => {
          if (host.value.publicUrl || ++tries > 30) return clearInterval(hostTimer);
          await refreshHost();
        }, 1500);
      });

      return {
        state, room, keys, clockSec, toast, joined, turn,
        running, canAct, canPause, isDeploy, bothReady, urgent, clockText, statusText, feed,
        phaseLabel, acting, stepText,
        at, icon, meta: BP.meta, isHot, pickGroups, banGroups, pickCount, banCount, opText,
        control, inviteUrl, playerBase, copyInvite, seatText, isOnline,
        liveUrl, copyLive, openLive
      };
    }
  }).component('pet-card', BP.petCard).mount('#app');
})();
