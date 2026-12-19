/* 奥奇 1v1 BP · 选手端 */
(function () {
  'use strict';

  const { createApp, ref, computed, onMounted } = Vue;
  const BP = window.BP;
  const R = BP.R;
  const STORE = 'aoqi_bp_player';

  createApp({
    setup() {
      const joined = ref(false);
      const roomInput = ref('');
      const gateMsg = ref('');
      const state = ref(R.initialState());
      const side = ref('A');
      const token = ref('');
      const code = ref('');
      const query = ref('');
      const element = ref('');
      const specialTab = ref('');
      const selected = ref(null);
      const overCell = ref(null);
      const clockSec = ref(0);
      const toast = ref('');
      const clock = BP.makeClock();
      let link = null;
      let toastTimer = null;

      const opp = computed(() => (side.value === 'A' ? 'B' : 'A'));
      const roomCode = computed(() => code.value || '—');
      const running = computed(() => !!state.value.timer && state.value.timer.running);
      const isDeploy = computed(() => state.value.phase === 'deploy' || state.value.phase === 'done');
      const urgent = computed(() => running.value && clockSec.value <= 20);
      const clockText = computed(() => BP.fmtClock(clockSec.value));
      const turn = computed(() => R.currentTurn(state.value));
      const used = computed(() => R.usedIds(state.value));
      const myTurn = computed(() => {
        const t = turn.value;
        return !!t && t.side === side.value;
      });
      const statusText = computed(() => {
        const p = state.value.phase;
        if (p === 'idle') return '等待导播开始';
        if (p === 'done') return 'BP 已结束';
        if (p === 'deploy') return '布阵中';
        const t = turn.value;
        if (!t) return '';
        if (t.side === side.value) return '轮到你' + (t.action === 'ban' ? '禁用' : '选择');
        return '等待 ' + t.side + ' 方';
      });
      const elements = computed(() => [...new Set(BP.POOL.map(c => c.element).filter(Boolean))].sort());
      const filtered = computed(() => {
        const q = query.value.trim().toLowerCase();
        const el = element.value;
        const sp = specialTab.value;
        return BP.POOL.filter(c =>
          (!q || c.displayName.toLowerCase().includes(q) || String(c.element || '').toLowerCase().includes(q)) &&
          (!el || c.element === el) &&
          (!sp || BP.hasSpecial(c, sp))
        ).reverse();
      });
      const bench = computed(() => state.value.pick[side.value].filter(id => !state.value.deploy[side.value].includes(id)));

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
        clock.sync(data.room && data.room.serverTime);
        clockSec.value = clock.remaining(data.state);
      }

      async function enter(chosenSide, savedToken) {
        const codeIn = String(roomInput.value || '').trim();
        const useSide = chosenSide === 'B' ? 'B' : 'A';
        if (!/^\d{4}$/.test(codeIn)) { gateMsg.value = '请输入 4 位房间号'; return; }
        gateMsg.value = '';
        try {
          const data = await BP.joinByRoom(codeIn, useSide, savedToken);
          token.value = data.token;
          code.value = data.code;
          side.value = data.side;
          apply(data);
          sessionStorage.setItem(STORE, JSON.stringify({ code: data.code, token: data.token, side: data.side }));
          joined.value = true;
          if (link) link.close();
          link = BP.connect(data.code, data.token, apply, null);
        } catch (e) {
          gateMsg.value = e.message;
        }
      }

      async function pick(c) {
        if (used.value.has(c.id)) return;
        const t = turn.value;
        if (!t) return say('当前不在 BP 阶段');
        if (t.side !== side.value) return say('还没轮到你');
        try {
          apply(await BP.sendAction(code.value, token.value, t.action, c.id));
        } catch (e) {
          say(e.message);
        }
      }

      function onDrag(e, c) {
        if (!c) { e.preventDefault(); return; }
        e.dataTransfer.setData('text/plain', String(c.id));
        e.dataTransfer.effectAllowed = 'move';
      }

      async function place(id, index) {
        if (id == null) return;
        try {
          apply(await BP.sendDeploy(code.value, token.value, id, index));
        } catch (e) {
          say(e.message);
        }
      }

      function drop(e, index) {
        overCell.value = null;
        const id = Number(e.dataTransfer.getData('text/plain'));
        if (!id) return;
        selected.value = null;
        place(id, index);
      }

      function tapCell(index) {
        const current = state.value.deploy[side.value][index];
        if (selected.value == null) {
          if (current != null) selected.value = current;
          return;
        }
        const id = selected.value;
        selected.value = null;
        place(id, index);
      }

      onMounted(async () => {
        setInterval(() => { clockSec.value = clock.remaining(state.value); }, 250);

        const params = new URLSearchParams(location.search);
        // 链接带房间号和阵营时直接入场，方便导播把两条链接分别发给选手
        const urlRoom = params.get('room');
        const urlSide = params.get('side');
        if (urlRoom && urlSide) {
          roomInput.value = urlRoom;
          await enter(urlSide);
          return;
        }
        // 兼容旧邀请码链接
        const urlKey = params.get('key');
        if (urlKey) {
          try {
            const data = await BP.joinRoom(urlKey.toUpperCase());
            token.value = data.token;
            code.value = data.code;
            side.value = data.side;
            apply(data);
            sessionStorage.setItem(STORE, JSON.stringify({ code: data.code, token: data.token, side: data.side }));
            joined.value = true;
            link = BP.connect(data.code, data.token, apply, null);
          } catch (e) { gateMsg.value = e.message; }
          return;
        }

        let saved = null;
        try { saved = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch (e) { saved = null; }
        if (saved && saved.code && saved.token) {
          try {
            const res = await fetch('/api/room/' + saved.code + '/state?token=' + encodeURIComponent(saved.token));
            if (res.ok) {
              const data = await res.json();
              token.value = saved.token;
              code.value = saved.code;
              side.value = saved.side;
              apply(data);
              joined.value = true;
              link = BP.connect(saved.code, saved.token, apply, null);
            }
          } catch (e) { /* 回到输入房间号 */ }
        }
      });

      return {
        BP, joined, roomInput, gateMsg, state, side, opp, roomCode, query, element, specialTab, selected, overCell, toast,
        running, isDeploy, urgent, clockText, statusText, myTurn, used, elements, filtered, bench, specialTabs: BP.SPECIAL_TABS,
        at, enter, pick, onDrag, drop, tapCell
      };
    }
  }).component('pet-card', BP.petCard).mount('#app');
})();
