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
      const host = ref({ primaryIp: '', lanIps: [], playerPort: 8766 });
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
      const statusText = computed(() => {
        const p = state.value.phase;
        if (p === 'idle') {
          const j = room.value.joined || {};
          if (!j.A || !j.B) return '等待选手加入';
          return '等待开始';
        }
        if (p === 'done') return 'BP 已结束';
        if (p === 'deploy') return '布阵中';
        const t = turn.value;
        if (!t) return '';
        return t.side + ' 方' + (t.action === 'ban' ? '禁用' : '选择') + ' · ' + (state.value.step + 1) + ' / 24';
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
        clock.sync(data.room && data.room.serverTime);
        clockSec.value = clock.remaining(data.state);
      }

      function inviteUrl(side) {
        const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
        const ip = local ? (host.value.primaryIp || location.hostname) : location.hostname;
        return 'http://' + ip + ':' + host.value.playerPort + '/?key=' + keys.value[side];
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

      async function boot() {
        try { host.value = await BP.roomInfo(); } catch (e) { /* 用默认主机名兜底 */ }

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
      });

      return {
        state, room, keys, clockSec, toast,
        running, canAct, canPause, isDeploy, urgent, clockText, statusText, feed,
        at, control, inviteUrl, copyInvite
      };
    }
  }).component('pet-card', BP.petCard).mount('#app');
})();
