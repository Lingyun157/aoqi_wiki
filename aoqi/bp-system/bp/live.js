/* 奥奇 1v1 BP · 直播端（只读展示） */
(function () {
  'use strict';

  const { createApp, ref, computed, onMounted, nextTick } = Vue;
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

      /* ---------- 直播演出：中央登场 → 缩小飞入槽位 / 阶段转场 ---------- */
      const spot = ref(null);
      const spotlightEl = ref(null);
      const bannerText = ref('');
      const bannerKey = ref(0);
      const flashKey = ref(0);
      const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      let prevSnap = null;
      let queue = [];
      let playing = false;
      let bannerTimer = null;
      let flashTimer = null;
      const sleep = ms => new Promise(r => setTimeout(r, ms));

      /* ---------- 龙尊专属出场动画预设（素材由用户放入 assets/dragon-intro/） ----------
       * 命名优先级：{精灵ID}.webp / .webm / .mp4 / .gif → dragon-intro.webp / .webm / .mp4 / .gif
       * 默认展示 2s（图片与视频一致），淡出后接原有缩小飞入槽位；
       * 淡入+展示+淡出总时长与 BP.R.INTRO_PAUSE_MS 一致，服务端据此冻结倒计时；
       * 找不到任何素材时返回 false，playSpotlight 原样执行既有中央登场演出（降档保持不变）。
       */
      const INTRO_FADE_IN = 180;
      const INTRO_HOLD = 2000;
      const INTRO_FADE_OUT = 260;
      const INTRO_DIR = '../assets/dragon-intro/';
      const INTRO_EXTS = [
        { ext: 'webp', video: false },
        { ext: 'webm', video: true },
        { ext: 'mp4', video: true },
        { ext: 'gif', video: false }
      ];
      const introCache = new Map();
      function introCandidates(id) {
        const names = [];
        for (const e of INTRO_EXTS) names.push({ name: String(id) + '.' + e.ext, video: e.video });
        for (const e of INTRO_EXTS) names.push({ name: 'dragon-intro.' + e.ext, video: e.video });
        return names.map(x => ({ url: INTRO_DIR + x.name, video: x.video }));
      }
      async function loadDragonIntro(id) {
        if (introCache.has(id)) return introCache.get(id);
        for (const c of introCandidates(id)) {
          try {
            const res = await fetch(c.url, { cache: 'no-store' });
            if (!res.ok) continue;
            const type = res.headers.get('content-type') || '';
            if (!/^(image|video)\//.test(type)) continue;
            const blob = await res.blob();
            if (blob.size < 100) continue;
            const found = { url: URL.createObjectURL(blob), video: c.video };
            introCache.set(id, found);
            return found;
          } catch (e) { /* 探测下一个候选 */ }
        }
        introCache.set(id, null);
        return null;
      }
      async function fade(el, from, to, ms) {
        if (!el || !el.animate) return;
        const a = el.animate([{ opacity: from }, { opacity: to }],
          { duration: ms, easing: 'ease', fill: 'forwards' });
        await a.finished.catch(() => {});
      }
      async function playDragonIntro(id) {
        if (reducedMotion || id == null) return false;
        const asset = await loadDragonIntro(id);
        if (!asset) return false;
        const overlay = document.createElement('div');
        overlay.className = 'dragon-intro-overlay';
        const media = document.createElement(asset.video ? 'video' : 'img');
        if (asset.video) {
          media.muted = true;
          media.playsInline = true;
          media.autoplay = true;
        }
        media.src = asset.url;
        overlay.appendChild(media);
        document.body.appendChild(overlay);
        try {
          await fade(overlay, 0, 1, INTRO_FADE_IN);
          if (asset.video) {
            await new Promise((resolve, reject) => {
              let done = false;
              const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
              const timer = setTimeout(finish, INTRO_HOLD);
              media.addEventListener('ended', finish, { once: true });
              media.addEventListener('error', () => {
                if (done) return; done = true; clearTimeout(timer); reject(new Error('intro video error'));
              }, { once: true });
              const p = media.play();
              if (p && p.catch) p.catch(finish);
            });
          } else {
            await sleep(INTRO_HOLD);
          }
          await fade(overlay, 1, 0, INTRO_FADE_OUT);
          return true;
        } catch (e) {
          return false;
        } finally {
          overlay.remove();
        }
      }

      const STAGE_LABEL = { ban: '禁用阶段', pick: '选择阶段', deploy: '布阵阶段', done: 'BP 结束' };
      function triggerStage(prevPhase, nextPhase) {
        if (prevPhase === nextPhase) return;
        flashKey.value++;
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { flashKey.value = 0; }, 950);
        const label = STAGE_LABEL[nextPhase];
        if (!label) return;
        bannerText.value = label;
        bannerKey.value++;
        clearTimeout(bannerTimer);
        bannerTimer = setTimeout(() => { bannerText.value = ''; }, 1450);
      }

      // 对比前后状态，找出新落位的精灵（仅首次连接不回放历史）
      function detectEvents(prev, next) {
        if (!prev || !next) return [];
        const out = [];
        for (const side of ['A', 'B']) {
          for (const kind of ['pick', 'ban']) {
            const before = (prev[kind] && prev[kind][side]) || [];
            const after = (next[kind] && next[kind][side]) || [];
            for (let i = 0; i < after.length; i++) {
              const id = after[i];
              if (id != null && id !== before[i]) {
                out.push({ kind, side, slot: i, id, ch: BP.CHAR[id], cat: BP.CAT_OF(id) || 'other' });
              }
            }
          }
        }
        return out;
      }

      async function playSpotlight(ev) {
        if (!ev || !ev.ch) return;
        const target = document.querySelector('[data-slot="' + ev.kind + '-' + ev.side + '-' + ev.slot + '"] ' +
          (ev.kind === 'pick' ? '.pick-portrait' : ''));
        if (!target) return;

        // 0) 龙尊选择：先播专属出场动画；无素材时返回 false，走原登场演出
        const isDragon = ev.cat === 'dragon';
        const introPlayed = (ev.kind === 'pick' && isDragon) ? await playDragonIntro(ev.id) : false;

        spot.value = ev;
        await nextTick();
        const el = spotlightEl.value;
        const card = el && el.querySelector('.spot-card');
        if (!el || !card || !el.animate) { spot.value = null; return; }

        // 1) 中央放大登场（龙尊更隆重；专属动画已播时跳过放大，直接衔接飞入槽位）
        if (!introPlayed) {
          const enter = el.animate([
            { opacity: 0, transform: 'translate(-50%,-50%) scale(.42)' },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1.08)', offset: .72 },
            { opacity: 1, transform: 'translate(-50%,-50%) scale(1)' }
          ], { duration: isDragon ? 640 : 520, easing: 'cubic-bezier(.22,.85,.24,1)', fill: 'forwards' });
          await enter.finished.catch(() => {});
          await sleep(isDragon ? 520 : 320);
        }

        // 2) 逐渐缩小并平移到对应槽位
        const r = target.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        const dx = (r.left + r.width / 2) - (c.left + c.width / 2);
        const dy = (r.top + r.height / 2) - (c.top + c.height / 2);
        const sx = Math.max(.08, r.width / Math.max(1, c.width));
        const sy = Math.max(.08, r.height / Math.max(1, c.height));
        const fly = el.animate([
          { opacity: 1, transform: 'translate(-50%,-50%) scale(1)' },
          { opacity: .92, transform: 'translate(calc(-50% + ' + dx + 'px),calc(-50% + ' + dy + 'px)) scale(' + sx + ',' + sy + ')' }
        ], { duration: 560, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
        await fly.finished.catch(() => {});
        spot.value = null;

        // 3) 落位反馈：槽位轻微弹入 + 光带扫过
        target.classList.remove('just-landed');
        void target.offsetWidth;
        target.classList.add('just-landed');
        setTimeout(() => target.classList.remove('just-landed'), 700);
      }

      async function drain() {
        if (playing) return;
        playing = true;
        while (queue.length) {
          const ev = queue.shift();
          try { await playSpotlight(ev); } catch (e) { spot.value = null; }
        }
        playing = false;
      }
      function enqueue(ev) {
        if (reducedMotion) return;
        queue.push(ev);
        if (queue.length > 6) queue.splice(0, queue.length - 6); // 积压时丢弃最旧演出，状态始终实时
        drain();
      }

      const running = computed(() => !!state.value.timer && state.value.timer.running);
      const urgent = computed(() => running.value && clockSec.value <= 20);
      const clockText = computed(() => state.value.phase === 'done' ? '00:00' : BP.fmtClock(clockSec.value));
      // 时间条与计时器同源：按当前阶段总时长换算剩余百分比
      const totalSec = computed(() => {
        const p = state.value.phase;
        if (p === 'ban' || p === 'pick') return R.STEP_DURATION;
        return 0;
      });
      const timePct = computed(() => totalSec.value
        ? Math.max(0, Math.min(100, clockSec.value / totalSec.value * 100)) : 0);
      const turn = computed(() => R.currentTurn(state.value));
      const phaseLabel = computed(() => {
        const p = state.value.phase;
        if (p === 'idle') return '准备阶段';
        if (p === 'ban') return '禁用阶段';
        if (p === 'pick') return '选择阶段';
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
      function deployStyle(c, i) {
        return Object.assign({}, cardStyle(c), { '--i': i - 1 });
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
        const next = data.state;
        const snap = { phase: next.phase, pick: next.pick, ban: next.ban };
        if (prevSnap) {
          triggerStage(prevSnap.phase, next.phase);
          detectEvents(prevSnap, next).forEach(enqueue);
        } else if (next.phase !== 'idle') {
          triggerStage('idle', next.phase);
        }
        prevSnap = JSON.parse(JSON.stringify(snap));
        state.value = next;
        clock.sync(data.room && data.room.serverTime);
        clockSec.value = clock.remaining(data.state);
      }

      function subscribe(code, token) {
        if (link) link.close();
        prevSnap = null; queue = []; spot.value = null; bannerText.value = ''; flashKey.value = 0;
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
        running, urgent, clockText, timePct, phaseLabel, acting, stepText,
        pickGroups, banGroups, pickCount, banCount, arrCount, slotLabel, scoreA, scoreB,
        spot, spotlightEl, bannerText, bannerKey, flashKey, deployStyle,
        at, icon, meta: BP.meta, isHot, enter, portrait, elColor, cardStyle
      };
    }
  }).mount('#app');
})();
