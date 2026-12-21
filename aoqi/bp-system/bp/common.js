/* 奥奇 1v1 BP · 前端公共层：房间连接、状态同步、精灵卡组件 */
(function () {
  'use strict';

  const R = window.BPRules;
  const C = window.BPCategories;
  const POOL = window.BP_POOL.characters;
  const CHAR = Object.fromEntries(POOL.map(c => [c.id, c]));
  // 三池：龙尊 / 通灵 / 其他，供选择池按当前步骤类别过滤
  const POOLS = C.buildPools(POOL);
  const CAT_OF = id => {
    const c = CHAR[id];
    return c ? C.categoryOf(c) : 'other';
  };
  const ICON_BASE = '../assets/icons/';
  const PORTRAIT_BASE = '../assets/portraits/';

  /* 属性 → 主题色：用于直播端半身像卡片底部光带。神水=蓝、神火=红、神草=绿 … */
  const ELEMENT_COLORS = {
    '神光':   { main: '#f0a93b', light: '#ffe19a', rgb: '240,169,59' },
    '神暗':   { main: '#7c5cc4', light: '#c3aef2', rgb: '124,92,196' },
    '神火':   { main: '#e0533d', light: '#ffa07e', rgb: '224,83,61' },
    '神灵':   { main: '#2fa9be', light: '#92e4ec', rgb: '47,169,190' },
    '神草':   { main: '#43a35c', light: '#a2e28c', rgb: '67,163,92' },
    '神水':   { main: '#3789e0', light: '#8ec8f6', rgb: '55,137,224' },
    '神幻':   { main: '#d6539d', light: '#ffadd6', rgb: '214,83,157' },
    '神无极': { main: '#8b91a8', light: '#d5daea', rgb: '139,145,168' }
  };
  function elColor(el) { return ELEMENT_COLORS[el] || ELEMENT_COLORS['神无极']; }
  function portrait(c) { return c && c.id ? PORTRAIT_BASE + c.id + '.webp' : ''; }

  /* ---------- 网络 ---------- */
  async function request(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* 非 JSON 响应 */ }
    if (!res.ok) throw new Error(data.error || '请求失败');
    return data;
  }

  function createRoom() { return request('POST', '/api/room'); }
  function joinRoom(key) { return request('POST', '/api/join', { key }); }
  function joinByRoom(code, side, token) { return request('POST', '/api/joinByRoom', { code, side, token: token || '' }); }
  function roomInfo() { return request('GET', '/api/info'); }
  function sendControl(code, token, cmd) { return request('POST', '/api/room/' + code + '/control', { token, cmd }); }
  function sendAction(code, token, type, id) { return request('POST', '/api/room/' + code + '/action', { token, type, id: id == null ? null : id }); }
  function sendDeploy(code, token, id, index) { return request('POST', '/api/room/' + code + '/deploy', { token, id, index }); }

  /* 实时通道：SSE 推送 + 断线自动重连 + 兜底轮询 */
  function connect(code, token, onSnapshot, onStatus) {
    let es = null;
    let closed = false;
    let retry = 0;
    const url = '/api/room/' + code + '/stream?token=' + encodeURIComponent(token);

    function open() {
      if (closed) return;
      es = new EventSource(url);
      es.onopen = () => {
        retry = 0;
        onStatus && onStatus(true);
        // 连接建立时立即拉一次，补上建连窗口内可能错过的席位变化
        request('GET', '/api/room/' + code + '/state?token=' + encodeURIComponent(token))
          .then(onSnapshot).catch(() => {});
      };
      es.onmessage = e => {
        try { onSnapshot(JSON.parse(e.data)); } catch (err) { /* 忽略坏帧 */ }
      };
      es.onerror = () => {
        onStatus && onStatus(false);
        es.close();
        if (closed) return;
        retry = Math.min(retry + 1, 6);
        setTimeout(open, 400 * retry);
      };
    }
    open();

    // 兜底：SSE 异常时也能拿到状态
    const poll = setInterval(async () => {
      if (closed) return;
      try {
        const data = await request('GET', '/api/room/' + code + '/state?token=' + encodeURIComponent(token));
        onSnapshot(data);
      } catch (e) { /* 轮询失败静默 */ }
    }, 1500);

    return { close() { closed = true; clearInterval(poll); if (es) es.close(); } };
  }

  /* ---------- 展示辅助 ---------- */
  // 精灵副标题：属性 · 职业（同行显示）。特殊职业优先于基础职业。
  const SPECIAL_TABS = ['召唤师', '通灵师', '超级英雄'];
  function meta(pet) {
    if (!pet) return '';
    const sp = (pet.specialJobs || []).filter(Boolean).join('·');
    return [pet.element, sp || pet.job].filter(Boolean).join(' · ');
  }
  function hasSpecial(pet, tab) {
    return !!(pet && pet.specialJobs && pet.specialJobs.includes(tab));
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }

  /* 服务端时间与本地时间的偏差，用于把 deadline 换算成本地倒计时 */
  function makeClock() {
    let offset = 0;
    return {
      sync(serverTime) { if (serverTime) offset = serverTime - Date.now(); },
      remaining(state) { return R.remaining(state, Date.now() + offset); }
    };
  }

  /* ---------- 精灵卡：头像 + 名字 + 属性 · 职业 ---------- */
  const petCard = {
    name: 'pet-card',
    props: {
      pet: { type: Object, default: null },
      banned: { type: Boolean, default: false },
      locked: { type: Boolean, default: false },
      drag: { type: Boolean, default: false },
      selected: { type: Boolean, default: false }
    },
    template: `
      <div class="pet" :class="{banned, locked, drag, sel: selected, empty: !pet}" :draggable="drag ? 'true' : 'false'" :title="pet ? pet.displayName : ''">
        <div class="face">
          <template v-if="pet">
            <img v-if="pet.icon" :src="ICON_BASE + pet.icon" :alt="pet.displayName" draggable="false">
            <span v-else class="ph"></span>
          </template>
        </div>
        <template v-if="pet">
          <div class="nm">{{ pet.displayName }}</div>
          <div class="el">{{ meta(pet) }}</div>
        </template>
      </div>`,
    setup() { return { ICON_BASE, meta }; }
  };

  window.BP = {
    R, C, POOL, CHAR, POOLS, CAT_OF,
    createRoom, joinRoom, joinByRoom, roomInfo, sendControl, sendAction, sendDeploy, connect,
    fmtClock, makeClock, meta, hasSpecial, SPECIAL_TABS, petCard,
    PORTRAIT_BASE, ELEMENT_COLORS, elColor, portrait
  };
})();
