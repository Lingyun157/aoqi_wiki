/* 1v1 BP 界面：导播端 / 选手端，localStorage 多端同步 */
(function () {
  'use strict';
  const R = window.BPRules;
  const POOL = window.BP_POOL.characters;
  const POOL_IDS = new Set(POOL.map(c => c.id));
  const CHAR = new Map(POOL.map(c => [c.id, c]));
  const KEY = 'aoqi_bp_v1';
  const $ = s => document.querySelector(s);
  let state = loadState();
  let view = new URLSearchParams(location.search).get('view') || 'director';
  if (!['director', 'A', 'B'].includes(view)) view = 'director';
  let lastTimeoutAt = 0;
  let lastVersion = state.version;
  let selectedId = null; // 布阵阶段：点击选中的精灵，再点击格子放置/交换

  function loadState() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    const s = R.initialState();
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
    return s;
  }

  function commit(next) {
    if (!next || next.version <= state.version) return;
    state = next;
    lastVersion = state.version;
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
    renderAll();
  }

  function syncFromStorage() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.version > lastVersion) {
        state = s;
        lastVersion = s.version;
        renderAll();
      }
    } catch (e) { /* ignore */ }
  }

  function setView(v) {
    view = v;
    const u = new URL(location.href);
    u.searchParams.set('view', v);
    history.replaceState(null, '', u);
    renderAll();
  }

  function fmt(sec) {
    const m = Math.floor(sec / 60), s = sec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function phaseText() {
    switch (state.phase) {
      case 'idle': return '待开始';
      case 'ban': case 'pick': {
        const t = R.currentTurn(state);
        return (state.phase === 'ban' ? 'BAN' : 'PICK') + ' 阶段 · ' + (t ? t.side + ' 方' : '');
      }
      case 'deploy': return '布阵阶段';
      case 'done': return '已完成';
      default: return state.phase;
    }
  }

  function miniHTML(c, opts) {
    opts = opts || {};
    if (!c) return '<div class="mini empty">空</div>';
    const cls = ['mini', opts.drag ? 'drag' : '', opts.banned ? 'banned' : '', opts.sel ? 'sel' : ''].filter(Boolean).join(' ');
    const icon = c.icon ? '../assets/icons/' + c.icon : '';
    const face = icon
      ? '<img src="' + icon + '" alt="">'
      : '<div class="ph">' + String(c.displayName || '').slice(-1) + '</div>';
    return '<div class="' + cls + '" draggable="' + (opts.drag ? 'true' : 'false') + '" data-id="' + c.id + '" title="' + c.displayName + '">' +
      face + '<div class="mid">' + c.id + '</div><div class="el">' + (c.element || '') + '</div>' +
      '<div class="nm">' + c.displayName + '</div></div>';
  }

  function fillSlots(el, ids, side, kind, count, interactive) {
    let html = '';
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      html += miniHTML(id != null ? CHAR.get(id) : null, { banned: kind === 'ban' });
    }
    el.innerHTML = html;
    if (interactive) {
      [...el.children].forEach((node, idx) => {
        node.dataset.slot = String(idx);
        node.addEventListener('dragover', e => { e.preventDefault(); node.classList.add('drop-ok'); });
        node.addEventListener('dragleave', () => node.classList.remove('drop-ok'));
        node.addEventListener('drop', e => {
          e.preventDefault();
          node.classList.remove('drop-ok');
          const id = Number(e.dataTransfer.getData('text/plain'));
          if (id) doAction(side, kind, id);
        });
      });
    }
  }

  function doAction(side, action, id) {
    const res = R.applyAction(state, side, action, id, Date.now(), POOL_IDS);
    if (!res.ok) { flash(res.error); return; }
    commit(res.state);
  }

  let flashTimer = null;
  function flash(msg) {
    const bar = $('#rulebar');
    if (!bar) return;
    const old = bar.dataset.orig || bar.textContent;
    bar.dataset.orig = old;
    bar.textContent = '⚠ ' + msg;
    bar.style.color = '#e57373';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { bar.textContent = old; bar.style.color = ''; }, 1800);
  }

  function renderHeader() {
    $('#phaseChip').textContent = phaseText();
    $('#phaseChip').classList.toggle('live', state.timer.running);
    document.querySelectorAll('.views button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  }

  function renderClock() {
    const r = R.remaining(state, Date.now());
    $('#clock').textContent = fmt(r);
    $('#clock').classList.toggle('urgent', state.timer.running && r <= 20);
  }

  function renderDirector() {
    const canAct = state.phase === 'ban' || state.phase === 'pick';
    const turn = R.currentTurn(state);
    for (const side of ['A', 'B']) {
      const cap = side === 'A' ? 'dirA' : 'dirB';
      fillSlots($('#' + cap + 'Ban'), state.ban[side], side, 'ban', 5, false);
      fillSlots($('#' + cap + 'Pick'), state.pick[side], side, 'pick', 7, false);
      $('#dir' + side + 'Count').textContent = state.pick[side].length + '/7';
    }
    $('#dirTurn').textContent = canAct
      ? '当前：' + turn.side + ' 方' + (turn.action === 'ban' ? '禁用' : '选择') + '（第 ' + (state.step + 1) + '/24 步）'
      : state.phase === 'deploy' ? '双方正在布阵' : state.phase === 'done' ? 'BP 已结束' : '点击「开始 BP」开始';

    const dots = R.ORDER.map((o, i) => {
      const cls = ['dot', o.action + '-' + o.side.toLowerCase(), i < state.step ? 'done' : '', i === state.step && canAct ? 'cur' : ''].filter(Boolean).join(' ');
      return '<span class="' + cls + '" title="' + (i + 1) + '. ' + o.side + ' ' + o.action + '"></span>';
    }).join('');
    $('#stepDots').innerHTML = dots;

    $('#btnStart').disabled = state.phase !== 'idle';
    $('#btnPause').disabled = state.phase === 'idle' || state.phase === 'done';
    $('#btnPause').textContent = state.timer.running ? '暂停' : '继续';
    $('#btnSkip').disabled = !canAct;
    $('#btnDeploy').disabled = !canAct;

    $('#dirLog').innerHTML = state.log.slice().reverse().map(l => '<div>' + new Date(l.t).toLocaleTimeString('zh-CN', { hour12: false }) + ' ' + l.text + '</div>').join('');

    const deploy = state.phase === 'deploy' || state.phase === 'done';
    $('#dirBoardStage').hidden = !deploy;
    if (deploy) {
      for (const side of ['A', 'B']) {
        $('#dirBoard' + side).innerHTML = state.deploy[side].map(id =>
          '<div class="cell' + (id != null ? ' filled' : '') + '">' + miniHTML(id != null ? CHAR.get(id) : null) + '</div>'
        ).join('');
      }
    }
  }

  function renderPlayer() {
    const my = view;                 // 'A' 或 'B'
    const opp = my === 'A' ? 'B' : 'A';
    $('#playerTitle').textContent = '选手 ' + my;
    document.querySelectorAll('.side-switch button').forEach(b => b.classList.toggle('on', b.dataset.side === my));

    const turn = R.currentTurn(state);
    const myTurn = !!turn && turn.side === my;
    let txt = '';
    if (state.phase === 'idle') txt = '等待导播开始';
    else if (state.phase === 'deploy') txt = '布阵中 · 把 7 只已选精灵放入九宫格';
    else if (state.phase === 'done') txt = 'BP 已结束';
    else txt = myTurn ? ('轮到你' + (turn.action === 'ban' ? '禁用' : '选择') + ' · 拖动或点击卡片') : '等待 ' + opp + ' 方' + (turn.action === 'ban' ? '禁用' : '选择');
    $('#playerTurn').textContent = txt;
    $('#playerTurn').style.color = myTurn ? 'var(--a)' : '';

    const act = turn ? turn.action : null;
    const canMine = myTurn && (state.phase === 'ban' || state.phase === 'pick');
    fillSlots($('#myBanSlots'), state.ban[my], my, 'ban', 5, canMine && act === 'ban');
    fillSlots($('#myPickSlots'), state.pick[my], my, 'pick', 7, canMine && act === 'pick');
    fillSlots($('#oppBanSlots'), state.ban[opp], opp, 'ban', 5, false);
    fillSlots($('#oppPickSlots'), state.pick[opp], opp, 'pick', 7, false);
    $('#myBanCount').textContent = state.ban[my].length + '/5';
    $('#myPickCount').textContent = state.pick[my].length + '/7';
    $('#oppBanCount').textContent = state.ban[opp].length + '/5';
    $('#oppPickCount').textContent = state.pick[opp].length + '/7';

    // 选择池：只显示图标 / ID / 属性，已被禁用或选择的置灰锁定
    const used = R.usedIds(state);
    const q = ($('#poolSearch').value || '').trim().toLowerCase();
    const el = $('#poolElement').value;
    const list = POOL.filter(c =>
      (!q || String(c.id).includes(q) || String(c.displayName).toLowerCase().includes(q) || String(c.element || '').toLowerCase().includes(q)) &&
      (!el || c.element === el)
    );
    $('#poolGrid').innerHTML = list.map(c => {
      const cls = used.has(c.id) ? 'mini locked' : 'mini drag';
      const icon = c.icon ? '../assets/icons/' + c.icon : '';
      const face = icon ? '<img src="' + icon + '" alt="">' : '<div class="ph">' + c.displayName.slice(-1) + '</div>';
      return '<div class="' + cls + '" draggable="' + (!used.has(c.id) ? 'true' : 'false') + '" data-id="' + c.id + '" title="' + c.displayName + '">' +
        face + '<div class="mid">' + c.id + '</div><div class="el">' + (c.element || '') + '</div><div class="nm">' + c.displayName + '</div></div>';
    }).join('');
    $('#poolCount').textContent = '可选 ' + POOL.filter(c => !used.has(c.id)).length + ' / ' + POOL.length;

    const deploying = state.phase === 'deploy' || state.phase === 'done';
    $('#poolSection').hidden = deploying;
    $('#playerDeployStage').hidden = !deploying;
    if (deploying) {
      const board = state.deploy[my];
      $('#myBoard').innerHTML = board.map((id, i) => {
        const cls = 'cell' + (id != null ? ' filled' : '');
        const node = '<div class="' + cls + '" data-cell="' + i + '">' + miniHTML(id != null ? CHAR.get(id) : null, { drag: id != null, sel: selectedId === id }) + '</div>';
        return node;
      }).join('');
      const bench = state.pick[my].filter(id => !board.includes(id));
      $('#benchCount').textContent = bench.length;
      $('#myBench').innerHTML = bench.map(id => miniHTML(CHAR.get(id), { drag: true, sel: selectedId === id })).join('') || '<div class="empty" style="color:var(--muted)">全部已布阵</div>';
    }
  }

  function renderAll() {
    renderHeader();
    renderClock();
    $('#view-director').hidden = view !== 'director';
    $('#view-player').hidden = view === 'director';
    if (view === 'director') renderDirector(); else renderPlayer();
  }

  function setupEvents() {
    document.querySelectorAll('.views button').forEach(b => b.onclick = () => setView(b.dataset.view));
    document.querySelectorAll('.side-switch button').forEach(b => b.onclick = () => setView(b.dataset.side));

    $('#poolSearch').addEventListener('input', renderPlayer);
    $('#poolElement').addEventListener('change', renderPlayer);

    // 点击卡片：直接执行当前回合动作
    $('#poolGrid').addEventListener('click', e => {
      const card = e.target.closest('.mini[data-id]');
      if (!card || card.classList.contains('locked')) return;
      const turn = R.currentTurn(state);
      if (!turn || turn.side !== view) { flash('现在不是你的回合'); return; }
      doAction(view, turn.action, Number(card.dataset.id));
    });
    $('#poolGrid').addEventListener('dragstart', e => {
      const card = e.target.closest('.mini[data-id]');
      if (!card || card.classList.contains('locked')) { e.preventDefault(); return; }
      e.dataTransfer.setData('text/plain', card.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
    });

    // 布阵：待布阵区与九宫格之间拖拽 / 交换
    function bindBoardDrag(root) {
      root.addEventListener('dragstart', e => {
        const card = e.target.closest('.mini[data-id]');
        if (!card) return;
        e.dataTransfer.setData('text/plain', card.dataset.id);
        e.dataTransfer.effectAllowed = 'move';
      });
    }
    bindBoardDrag($('#myBench'));
    bindBoardDrag($('#myBoard'));
    $('#myBoard').addEventListener('dragover', e => {
      const cell = e.target.closest('.cell');
      if (cell) { e.preventDefault(); cell.classList.add('over'); }
    });
    $('#myBoard').addEventListener('dragleave', e => {
      const cell = e.target.closest('.cell');
      if (cell) cell.classList.remove('over');
    });
    $('#myBoard').addEventListener('drop', e => {
      const cell = e.target.closest('.cell');
      if (!cell) return;
      e.preventDefault();
      cell.classList.remove('over');
      const id = Number(e.dataTransfer.getData('text/plain'));
      if (!id) return;
      const res = R.placeDeploy(state, view, id, Number(cell.dataset.cell), Date.now());
      if (!res.ok) { flash(res.error); return; }
      commit(res.state);
    });

    // 点击选中 → 点击格子放置/交换（与拖拽等价）
    $('#myBench').addEventListener('click', e => {
      const card = e.target.closest('.mini[data-id]');
      if (!card) return;
      selectedId = Number(card.dataset.id);
      renderPlayer();
    });
    $('#myBoard').addEventListener('click', e => {
      const cell = e.target.closest('.cell');
      if (!cell) return;
      const card = e.target.closest('.mini[data-id]');
      if (card && selectedId == null) { selectedId = Number(card.dataset.id); renderPlayer(); return; }
      if (selectedId == null) return;
      const res = R.placeDeploy(state, view, selectedId, Number(cell.dataset.cell), Date.now());
      selectedId = null;
      if (!res.ok) { flash(res.error); return; }
      commit(res.state);
    });

    $('#btnStart').onclick = () => { const r = R.start(state, Date.now()); if (r.ok) commit(r.state); };
    $('#btnPause').onclick = () => {
      const r = state.timer.running ? R.pause(state, Date.now()) : R.resume(state, Date.now());
      if (r.ok) commit(r.state);
    };
    $('#btnSkip').onclick = () => { const r = R.handleTimeout(state, Date.now(), POOL_IDS, Math.random); if (r.ok) commit(r.state); };
    $('#btnDeploy').onclick = () => {
      let cur = state;
      while (R.currentTurn(cur)) {
        const r = R.autoAction(cur, Date.now(), POOL_IDS, Math.random);
        if (!r.ok) break;
        cur = r.state;
      }
      commit(cur);
    };
    $('#btnReset').onclick = () => { const r = R.reset(state, Date.now()); if (r.ok) commit(r.state); };

    window.addEventListener('storage', e => { if (e.key === KEY) syncFromStorage(); });
  }

  function init() {
    // 属性下拉
    const els = [...new Set(POOL.map(c => c.element).filter(Boolean))].sort();
    $('#poolElement').insertAdjacentHTML('beforeend', els.map(e => '<option>' + e + '</option>').join(''));
    setupEvents();
    renderAll();

    setInterval(() => {
      renderClock();
      const r = R.remaining(state, Date.now());
      if (state.timer.running && r <= 0 && Date.now() - lastTimeoutAt > 1500) {
        lastTimeoutAt = Date.now();
        const res = R.handleTimeout(state, Date.now(), POOL_IDS, Math.random);
        if (res.ok) commit(res.state);
      }
    }, 250);
    setInterval(syncFromStorage, 400);
  }

  init();
})();
