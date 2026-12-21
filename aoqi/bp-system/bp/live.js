/* 奥奇 1v1 BP · 直播端（只读展示） */
(function () {
  'use strict';

  const { createApp, ref, computed, onMounted } = Vue;
  const BP = window.BP;
  const R = BP.R;
  const STORE = 'aoqi_bp_live';

  createApp({
    setup() {
      const state = ref(R.initialState());
      const connected = ref(false);
      const roomInput = ref('');
      const gateMsg = ref('');
      const clockSec = ref(0);
      const clock = BP.makeClock();
      let link = null;

      const running = computed(() => !!state.value.timer && state.value.timer.running);
      const urgent = computed(() => running.value && clockSec.value <= 20);
      const clockText = computed(() => state.value.phase === 'done' ? '00:00' : BP.fmtClock(clockSec.value));
      const turn = computed(() => R.currentTurn(state.value));
      const phaseLabel = computed(() => {
        const p = state.value.phase;
        if (p === 'idle') return '准备阶段';
        if (p === 'ban') return '禁用阶段';
        if (p === 'pick') return '选择阶段';
        if (p === 'deploy') return '布阵阶段';
        if (p === 'done') return 'BP 结束';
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

      function at(arr, i) {
        const id = arr[i];
        return id != null ? BP.CHAR[id] : null;
      }
      function icon(c) { return c && c.icon ? '../assets/icons/' + c.icon : ''; }
      // 直播端半身像：竖版头肩图 + 底部属性色光带，卡片上不显示任何文字
      function portrait(c) { return BP.portrait(c); }
      function elColor(c) { return BP.elColor(c && c.element); }
      function cardStyle(c) {
        if (!c) return {}; // 空卡不显示属性色光带
        const col = elColor(c);
        return { '--el-main': col.main, '--el-light': col.light, '--el-rgb': col.rgb };
      }
      function isHot(side, action, slot) {
        const t = turn.value;
        return !!t && t.side === side && t.action === action && !!t.op && t.op.slot === slot;
      }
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
      // 计分板（导播加分，旧房间无 score 时兜底 0）
      const scoreA = computed(() => (state.value.score && state.value.score.A) || 0);
      const scoreB = computed(() => (state.value.score && state.value.score.B) || 0);
      // 扁平槽位下标 → 类别名（0/1龙尊 2通灵 3/4/5/6其他）
      function slotLabel(slot) {
        return slot < 2 ? '龙尊' : slot === 2 ? '通灵' : '其他';
      }
      function apply(data) {
        if (!data || !data.state) return;
        state.value = data.state;
        clock.sync(data.room && data.room.serverTime);
        clockSec.value = clock.remaining(data.state);
      }

      function subscribe(code, token) {
        if (link) link.close();
        link = BP.connect(code, token, apply, null);
        sessionStorage.setItem(STORE, JSON.stringify({ code, token }));
        connected.value = true;
        gateMsg.value = '';
      }

      async function enter() {
        const code = String(roomInput.value || '').trim();
        if (!code) return;
        gateMsg.value = '连接中…';
        try {
          // 直播端用房间号 + 公开只读令牌接入；服务端为每个房间提供 viewerToken
          const res = await fetch('/api/viewer?room=' + encodeURIComponent(code));
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || '连接失败');
          subscribe(code, data.token);
        } catch (e) {
          gateMsg.value = e.message || '连接失败';
        }
      }

      onMounted(() => {
        const params = new URLSearchParams(location.search);
        let saved = null;
        try { saved = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch (e) { saved = null; }
        const urlRoom = params.get('room');
        const urlToken = params.get('v');
        const code = urlRoom || (saved && saved.code);
        if (code) {
          roomInput.value = code;
          // URL 带 v 时用指定令牌；只有房间号时一律重新换取，
          // 避免复用 sessionStorage 里其它房间的旧 viewerToken
          if (urlToken) subscribe(code, urlToken);
          else enter();
        }
        setInterval(() => { clockSec.value = clock.remaining(state.value); }, 250);
      });

      return {
        state, connected, roomInput, gateMsg, turn,
        running, urgent, clockText, phaseLabel, acting, stepText,
        pickGroups, banGroups, pickCount, banCount, arrCount, slotLabel, scoreA, scoreB,
        at, icon, meta: BP.meta, isHot, enter, portrait, elColor, cardStyle
      };
    }
  }).mount('#app');
})();
