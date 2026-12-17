/* 奥奇 1v1 BP · Vue 3 界面层（规则逻辑仍由 rules.js 提供） */
(function () {
  'use strict';
  const R = window.BPRules;
  const POOL = window.BP_POOL.characters;
  const POOL_IDS = new Set(POOL.map(c => c.id));
  const CHAR = Object.fromEntries(POOL.map(c => [c.id, c]));
  const KEY = 'aoqi_bp_v1';
  const { createApp, ref, computed, onMounted } = Vue;

  const app = createApp({
    setup() {
      const state = ref(loadState());
      const view = ref(normalizeView(new URLSearchParams(location.search).get('view')));
      const query = ref('');
      const element = ref('');
      const selectedId = ref(null);
      const overCell = ref(null);
      const clockSec = ref(0);
      const flashMsg = ref('');
      let lastVersion = state.value.version;
      let lastTimeoutAt = 0;
      let flashTimer = null;

      function normalizeView(v) { return ['A', 'B'].includes(v) ? v : 'director'; }
      function loadState() { return R.initialState(); }
      function fmt(sec) {
        sec = Math.max(0, sec);
        return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
      }
      function commit(next) {
        if (!next || next.version <= state.value.version) return;
        state.value = next;
        lastVersion = next.version;
        try { localStorage.setItem(KEY, JSON.stringify(next)); } catch (e) {}
      }
      function syncFromStorage() {
        try {
          const raw = localStorage.getItem(KEY);
          if (!raw) return;
          const next = JSON.parse(raw);
          if (next.version > state.value.version) { state.value = next; lastVersion = next.version; }
        } catch (e) {}
      }
      function flash(msg) {
        flashMsg.value = msg;
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { flashMsg.value = ''; }, 1800);
      }
      function setView(v) {
        view.value = v;
        const u = new URL(location.href);
        u.searchParams.set('view', v);
        history.replaceState(null, '', u);
      }

      // 派生状态
      const ban = computed(() => state.value.ban);
      const pick = computed(() => state.value.pick);
      const deploy = computed(() => state.value.deploy);
      const phase = computed(() => state.value.phase);
      const running = computed(() => !!state.value.timer && state.value.timer.running);
      const canAct = computed(() => phase.value === 'ban' || phase.value === 'pick');
      const canPause = computed(() => !['idle', 'done'].includes(phase.value));
      const isDeploy = computed(() => phase.value === 'deploy' || phase.value === 'done');
      const turn = computed(() => R.currentTurn(state.value));
      const used = computed(() => R.usedIds(state.value));
      const opp = computed(() => view.value === 'A' ? 'B' : 'A');
      const phaseText = computed(() => {
        if (phase.value === 'idle') return '待开始';
        if (phase.value === 'done') return '已完成';
        if (phase.value === 'deploy') return '布阵阶段';
        const t = turn.value;
        return (phase.value === 'ban' ? 'BAN' : 'PICK') + (t ? ' · ' + t.side : '');
      });
      const clockText = computed(() => fmt(clockSec.value));
      const urgent = computed(() => running.value && clockSec.value <= 20);
      const turnText = computed(() => {
        if (canAct.value && turn.value) {
          const t = turn.value;
          return '当前：' + t.side + ' 方' + (t.action === 'ban' ? '禁用' : '选择') + '（' + (state.value.step + 1) + '/24）';
        }
        if (phase.value === 'deploy') return '双方正在布阵';
        if (phase.value === 'done') return 'BP 已结束';
        return '点击「开始 BP」开始';
      });
      const playerTurnText = computed(() => {
        if (phase.value === 'idle') return '等待导播开始';
        if (phase.value === 'deploy') return '布阵中 · 把精灵放入九宫格';
        if (phase.value === 'done') return 'BP 已结束';
        const t = turn.value;
        if (!t) return '';
        if (t.side === view.value) return '轮到你 · ' + (t.action === 'ban' ? '禁用' : '选择');
        return '等待 ' + t.side + ' 方' + (t.action === 'ban' ? '禁用' : '选择');
      });
      const reversedLog = computed(() => state.value.log.slice().reverse().map(l => ({
        time: new Date(l.t).toLocaleTimeString('zh-CN', { hour12: false }), text: l.text
      })));
      const elements = computed(() => [...new Set(POOL.map(c => c.element).filter(Boolean))].sort());
      const filteredPool = computed(() => {
        const q = query.value.trim().toLowerCase();
        const el = element.value;
        return POOL.filter(c =>
          (!q || String(c.displayName).toLowerCase().includes(q) || String(c.element || '').toLowerCase().includes(q)) &&
          (!el || c.element === el)
        );
      });
      const availableCount = computed(() => POOL.filter(c => !used.value.has(c.id)).length);
      const bench = computed(() => pick.value[view.value].filter(id => !deploy.value[view.value].includes(id)));

      function at(arr, i) { const id = arr[i]; return id != null ? CHAR[id] : null; }

      function doAction(side, action, id) {
        const res = R.applyAction(state.value, side, action, id, Date.now(), POOL_IDS);
        if (!res.ok) return flash(res.error);
        commit(res.state);
      }
      function onPoolClick(c) {
        if (used.value.has(c.id)) return;
        const t = turn.value;
        if (!t || t.side !== view.value) return flash('现在不是你的回合');
        doAction(view.value, t.action, c.id);
      }
      function onPoolDrag(e, c) {
        if (used.value.has(c.id)) { e.preventDefault(); return; }
        e.dataTransfer.setData('text/plain', String(c.id));
        e.dataTransfer.effectAllowed = 'move';
      }
      function onSlotDrop(e, action) {
        const id = Number(e.dataTransfer.getData('text/plain'));
        if (id) doAction(view.value, action, id);
      }
      function onBenchDrag(e, id) {
        e.dataTransfer.setData('text/plain', String(id));
        e.dataTransfer.effectAllowed = 'move';
      }
      function onCellDrop(e, idx) {
        overCell.value = null;
        const id = Number(e.dataTransfer.getData('text/plain'));
        if (!id) return;
        const res = R.placeDeploy(state.value, view.value, id, idx, Date.now());
        selectedId.value = null;
        if (!res.ok) return flash(res.error);
        commit(res.state);
      }
      function onCellClick(idx) {
        const cur = deploy.value[view.value][idx];
        if (selectedId.value == null) {
          if (cur != null) selectedId.value = cur;
          return;
        }
        const res = R.placeDeploy(state.value, view.value, selectedId.value, idx, Date.now());
        selectedId.value = null;
        if (!res.ok) return flash(res.error);
        commit(res.state);
      }
      function start() { const r = R.start(state.value, Date.now()); if (r.ok) commit(r.state); }
      function togglePause() {
        const r = running.value ? R.pause(state.value, Date.now()) : R.resume(state.value, Date.now());
        if (r.ok) commit(r.state);
      }
      function skip() { const r = R.handleTimeout(state.value, Date.now(), POOL_IDS, Math.random); if (r.ok) commit(r.state); }
      function toDeploy() {
        let cur = state.value;
        while (R.currentTurn(cur)) {
          const r = R.autoAction(cur, Date.now(), POOL_IDS, Math.random);
          if (!r.ok) break;
          cur = r.state;
        }
        commit(cur);
      }
      function reset() { const r = R.reset(state.value, Date.now()); if (r.ok) commit(r.state); }

      onMounted(() => {
        setInterval(() => {
          clockSec.value = R.remaining(state.value, Date.now());
          if (running.value && clockSec.value <= 0 && Date.now() - lastTimeoutAt > 1500) {
            lastTimeoutAt = Date.now();
            const res = R.handleTimeout(state.value, Date.now(), POOL_IDS, Math.random);
            if (res.ok) commit(res.state);
          }
        }, 250);
        setInterval(syncFromStorage, 400);
        window.addEventListener('storage', e => { if (e.key === KEY) syncFromStorage(); });
      });

      return {
        viewTabs: [{ key: 'director', label: '导播端' }, { key: 'A', label: '选手 A' }, { key: 'B', label: '选手 B' }],
        state, view, query, element, selectedId, overCell, flashMsg,
        ban, pick, deploy, phase, running, canAct, canPause, isDeploy, used, opp,
        phaseText, clockText, urgent, turnText, playerTurnText, reversedLog,
        elements, filteredPool, availableCount, pool: POOL, charMap: CHAR, bench,
        at, setView, onPoolClick, onPoolDrag, onSlotDrop, onBenchDrag, onCellDrop, onCellClick,
        start, togglePause, skip, toDeploy, reset
      };
    }
  });

  // 精灵卡组件：仅头像 + 名字 + 属性，无编号、无多余图标
  app.component('pet-card', {
    props: {
      pet: { type: Object, default: null },
      banned: { type: Boolean, default: false },
      locked: { type: Boolean, default: false },
      drag: { type: Boolean, default: false },
      selected: { type: Boolean, default: false }
    },
    template: `<div class="mini" :class="{banned,locked,drag,sel:selected}" :draggable="drag?'true':'false'">
      <template v-if="pet">
        <img v-if="pet.icon" :src="'../assets/icons/'+pet.icon" :alt="pet.displayName" draggable="false">
        <div v-else class="ph">{{pet.displayName.slice(-1)}}</div>
        <div class="nm">{{pet.displayName}}</div>
        <div class="el">{{pet.element}}</div>
      </template>
    </div>`
  });

  app.mount('#app');
})();
