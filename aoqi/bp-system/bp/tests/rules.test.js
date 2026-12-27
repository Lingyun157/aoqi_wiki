const R = require('../rules.js');
const C = require('../categories.js');
const assert = require('assert');
const now = 1000000;

// 三池：用简单 ID 段模拟，交集为空
const seq = (start, n) => new Set(Array.from({length:n}, (_,i) => start + i + 1));
const pools = {
  dragon: seq(1000, 100),  // 龙尊
  spirit: seq(2000, 100),  // 通灵
  other:  seq(3000, 100),  // 其他
  all: null
};
pools.all = new Set([...pools.dragon, ...pools.spirit, ...pools.other]);

// 分类模块：龙尊17个、无重复
assert.strictEqual(C.DRAGON_IDS.length, 17);
assert.strictEqual(new Set(C.DRAGON_IDS).size, 17);
assert.strictEqual(C.categoryOf({ id: 7666 }), 'dragon');
assert.strictEqual(C.categoryOf({ id: 9998 }), 'dragon');
assert.strictEqual(C.categoryOf({ id: 7319, job: '神通灵师' }), 'spirit'); // 究不属于龙尊白名单，按职业归通灵
assert.strictEqual(C.categoryOf({ id: 6481, job: '神平衡' }), 'other');

// 通灵池细分：幻元师≠通灵师（小亚咪无通灵师标记 → 其他池）
assert.strictEqual(C.isSpiritJob({ job: '幻元师', specialJobs: [] }), false, '纯幻元师不算通灵师');
assert.strictEqual(C.isSpiritJob({ job: '幻元师', specialJobs: ['通灵师'] }), true, '带通灵师标记的幻元师算通灵师');

// 用真实 201 池校验：同形态只留 id 最大的黑金版，旧形态排除
const realPool = require('../../data/characters.json');
const realPools = C.buildPools(realPool);
assert.strictEqual(realPool.length, 201);
assert.strictEqual(realPools.dragon.size, 17);
assert.strictEqual(realPools.spirit.size, 16, '通灵池应为16只黑金版');
assert.strictEqual(realPools.all.size + realPools.excluded.size, 201, '三池+排除覆盖全部角色');
// 所有入池精灵必须具备高清方形头像与竖版半身像
const fs = require('fs');
for (const c of realPool) {
  assert.ok(c.icon && fs.existsSync('assets/icons/' + c.icon), '缺少头像: ' + c.id + ' ' + c.displayName);
  assert.ok(fs.existsSync('assets/portraits/' + c.id + '.webp'), '缺少半身像: ' + c.id + ' ' + c.displayName);
}
const groups = {};
realPool.filter(c => C.isSpiritJob(c)).forEach(c => {
  const k = C.spiritBaseName(c);
  (groups[k] = groups[k] || []).push(c);
});
for (const arr of Object.values(groups)) {
  const max = Math.max(...arr.map(c => c.id));
  assert(realPools.spirit.has(max), '每组黑金版应入通灵池: ' + max);
  for (const c of arr) if (c.id !== max) assert(realPools.excluded.has(c.id), '旧形态应排除: ' + c.id);
}
const xiaoyami = realPool.find(c => c.displayName.includes('小亚咪'));
assert.strictEqual(C.categoryOf(xiaoyami), 'other', '小亚咪应归其他池');

// 流程：17 回合，每回合 side/action/op 正确
assert.strictEqual(R.ORDER.length, 17);
assert.strictEqual(R.STEP_DURATION, 60);
const expect = [
  ['A','ban', ['dragon']],
  ['B','ban', ['dragon','dragon']],
  ['A','ban', ['dragon','spirit']],
  ['B','ban', ['spirit']],
  ['A','pick',['dragon']],
  ['B','pick',['dragon','dragon']],
  ['A','pick',['dragon','spirit']],
  ['B','pick',['spirit']],
  ['B','ban', ['other']],
  ['A','ban', ['other','other']],
  ['B','ban', ['other','other']],
  ['A','ban', ['other']],
  ['B','pick',['other']],
  ['A','pick',['other','other']],
  ['B','pick',['other','other']],
  ['A','pick',['other','other']],
  ['B','pick',['other']]
];
assert.strictEqual(R.ORDER.length, expect.length);
R.ORDER.forEach((t,i)=>{
  assert.strictEqual(t.side, expect[i][0], '回合'+(i+1)+' side');
  assert.strictEqual(t.action, expect[i][1], '回合'+(i+1)+' action');
  assert.deepStrictEqual(t.ops.map(o=>o.cat), expect[i][2], '回合'+(i+1)+' ops cat');
});

// 每方 ban 龙尊2/通灵1/其他3；pick 龙尊2/通灵1/其他4
function countOps(side, action, cat) {
  let n = 0;
  for (const t of R.ORDER) if (t.side === side && t.action === action) for (const op of t.ops) if (op.cat === cat) n++;
  return n;
}
for (const side of ['A','B']) {
  assert.strictEqual(countOps(side,'ban','dragon'),2);
  assert.strictEqual(countOps(side,'ban','spirit'),1);
  assert.strictEqual(countOps(side,'ban','other'),3);
  assert.strictEqual(countOps(side,'pick','dragon'),2);
  assert.strictEqual(countOps(side,'pick','spirit'),1);
  assert.strictEqual(countOps(side,'pick','other'),4);
}

// 完整走一遍：每回合按 op 逐个提交对应池的合法精灵
let s = R.start(R.initialState(), now).state;
assert.strictEqual(s.phase,'ban');
assert.strictEqual(R.remaining(s,now),60);
const counters = { dragon: 1000, spirit: 2000, other: 3000 };
function nextId(cat) { return ++counters[cat]; }
let atomic = 0;
while (R.currentTurn(s)) {
  const t = R.currentTurn(s);
  const id = nextId(t.op.cat);
  const res = R.applyAction(s, t.side, t.action, id, now, pools);
  assert(res.ok, 'step '+s.step+' sub '+s.sub+' '+res.error);
  s = res.state;
  atomic++;
}
assert.strictEqual(atomic, 26, '原子操作数应为 2+2+2+1+ ... = 26');
assert.strictEqual(s.phase,'done');
assert.strictEqual(s.step,17);
assert.strictEqual(R.currentTurn(s),null);
assert.strictEqual(s.timer.running,false);
assert.strictEqual(s.pick.A.filter(x=>x!=null).length,7);
assert.strictEqual(s.pick.B.filter(x=>x!=null).length,7);
assert.strictEqual(s.ban.A.filter(x=>x!=null).length,6);
assert.strictEqual(s.ban.B.filter(x=>x!=null).length,6);
// 选择即入阵：每方 7 只已选精灵全部自动进入 3×3 阵型
for (const side of ['A','B']) {
  const picks = s.pick[side].filter(x=>x!=null).sort((a,b)=>a-b);
  const placed = s.deploy[side].filter(x=>x!=null).sort((a,b)=>a-b);
  assert.deepStrictEqual(placed, picks, side + ' 方已选精灵应全部入阵');
}

// 选 2 只即布 2 只：BP 过程中阵型数量与已选数量始终同步
let inc = R.start(R.initialState(), now).state;
let pickCount = 0;
while (R.currentTurn(inc)) {
  const t = R.currentTurn(inc);
  const prevPicks = inc.pick[t.side].filter(x=>x!=null).length;
  inc = R.applyAction(inc, t.side, t.action, nextId(t.op.cat), now, pools).state;
  if (t.action === 'pick') {
    pickCount++;
    assert.strictEqual(inc.pick[t.side].filter(x=>x!=null).length, prevPicks + 1);
    assert.strictEqual(inc.deploy[t.side].filter(x=>x!=null).length, prevPicks + 1, '选几只就布几只');
  }
}

// 槽位落位正确：龙尊=0/1，通灵=2，其他=3/4/5/6
for (const side of ['A','B']) {
  assert(s.pick[side][0] > 1000 && s.pick[side][0] < 2000);
  assert(s.pick[side][1] > 1000 && s.pick[side][1] < 2000);
  assert(s.pick[side][2] > 2000 && s.pick[side][2] < 3000);
  for (let i=3;i<=6;i++) assert(s.pick[side][i] > 3000, 'other slot '+i);
}

// 三池隔离：ban龙尊回合不能提交其他池精灵
let s2 = R.start(R.initialState(), now).state;
assert.strictEqual(R.applyAction(s2,'A','ban',3001,now,pools).ok,false,'龙尊回合不能用其他池');
assert.strictEqual(R.applyAction(s2,'A','ban',1001,now,pools).ok,true);

// 已用 ID 拒绝
let s3 = R.applyAction(R.start(R.initialState(), now).state,'A','ban',1001,now,pools).state;
// 回合2是B操作，用A会失败；用B且用已用的1001应被拒
assert.strictEqual(R.applyAction(s3,'B','ban',1001,now,pools).ok,false,'已用ID应拒绝');

// 跳过：龙尊/通灵 pick 可跳过，跳过后该方该类后续自动跳过
let s4 = R.start(R.initialState(), now).state;
// 快速推进到第6回合（B pick 龙尊）之前
function runTo(step) {
  let st = R.start(R.initialState(), now).state;
  let guard = 0;
  while (R.currentTurn(st) && st.step < step && guard++ < 100) {
    const t = R.currentTurn(st);
    const id = nextId(t.op.cat);
    const r = R.applyAction(st, t.side, t.action, id, now, pools);
    assert(r.ok, r.error);
    st = r.state;
  }
  return st;
}
s4 = runTo(5); // 第6回合：B pick 龙尊1、龙尊2
assert.strictEqual(s4.step,5);
assert.strictEqual(R.currentTurn(s4).side,'B');
let sk = R.applyAction(s4,'B','pick',null,now,pools);
assert(sk.ok,'龙尊pick可跳过');
assert.strictEqual(sk.state.skipped.B.dragon,true);
// 继续本回合第二个op（龙尊2），跳过后应自动处理
sk = R.applyAction(sk.state,'B','pick',null,now,pools);
assert(sk.ok);
assert.strictEqual(sk.state.step,6);
// 第8回合 B pick 通灵可跳过
s4 = runTo(7);
sk = R.applyAction(s4,'B','pick',null,now,pools);
assert(sk.ok,'通灵pick可跳过');

// ban 不能跳过
let s5 = R.start(R.initialState(), now).state;
assert.strictEqual(R.applyAction(s5,'A','ban',null,now,pools).ok,false,'ban不能跳过');

// BP 进行中即可调整阵型：选第 1 只即入阵，随后可拖到任意格
let sm = R.start(R.initialState(), now).state;
while (R.currentTurn(sm) && sm.step < 4) {
  const t = R.currentTurn(sm);
  sm = R.applyAction(sm, t.side, t.action, nextId(t.op.cat), now, pools).state;
}
const t5 = R.currentTurn(sm);
assert.strictEqual(t5.side,'A');
const firstPicked = nextId(t5.op.cat);
sm = R.applyAction(sm,'A','pick',firstPicked,now,pools).state;
assert.strictEqual(sm.deploy.A[0],firstPicked,'选第1只即入阵第1格');
const moved = R.placeDeploy(sm,'A',firstPicked,4,now);
assert.strictEqual(moved.ok,true,'BP 进行中即可调整阵型');
assert.strictEqual(moved.state.deploy.A[0],null);
assert.strictEqual(moved.state.deploy.A[4],firstPicked);

let s6 = R.start(R.initialState(), now).state;
while (R.currentTurn(s6)) {
  const t = R.currentTurn(s6);
  s6 = R.applyAction(s6,t.side,t.action,nextId(t.op.cat),now,pools).state;
}
assert.strictEqual(s6.phase,'done');
assert.strictEqual(s6.timer.running,false);
assert.strictEqual(R.deployReady(s6),true);

// 非己方精灵不可布阵
let s7 = R.start(R.initialState(), now).state;
while (R.currentTurn(s7)) {
  const t = R.currentTurn(s7);
  s7 = R.applyAction(s7,t.side,t.action,nextId(t.op.cat),now,pools).state;
}
assert.strictEqual(R.placeDeploy(s7,'A',s7.pick.B.filter(x=>x!=null)[0],0,now).ok,false);

// 交换格位
let rr = R.placeDeploy(s7,'A',s7.pick.A.filter(x=>x!=null)[0],0,now);
s7 = rr.state;
rr = R.placeDeploy(s7,'A',s7.pick.A.filter(x=>x!=null)[0],8,now);
assert.strictEqual(rr.ok,true);
assert.strictEqual(rr.state.deploy.A[0],null);
assert.strictEqual(rr.state.deploy.A[8],s7.pick.A.filter(x=>x!=null)[0]);

// 超时：当前回合直接不选/不禁用（留空），而不是自动从卡池挑精灵
let s8 = R.start(R.initialState(), now).state;
s8 = R.applyAction(s8,'A','ban',1001,now,pools).state; // 回合1完成 → step=1（B ban 2个龙尊）
assert.strictEqual(s8.step,1);
const seed = 0.42;
const to = R.handleTimeout(s8, now, pools, ()=>seed);
assert.strictEqual(to.ok,true);
assert.strictEqual(to.state.step,2,'超时应推进B回合2个op并进入step2');
assert.strictEqual(to.state.ban.B.filter(x=>x!=null).length,0,'超时禁用位应留空，不自动选择');
assert.deepStrictEqual(to.state.ban.B,[null,null,null,null,null,null]);
// 连续超时直至 BP 结束：全程不应自动填入任何 ban/pick
let s8b = R.start(R.initialState(), now).state;
let guard = 0;
while (R.currentTurn(s8b) && guard++ < 30) {
  const r = R.handleTimeout(s8b, now, pools, ()=>seed);
  assert(r.ok, r.error);
  s8b = r.state;
}
assert.strictEqual(s8b.phase,'done');
assert.strictEqual(s8b.ban.A.filter(x=>x!=null).length + s8b.ban.B.filter(x=>x!=null).length, 0);
assert.strictEqual(s8b.pick.A.filter(x=>x!=null).length + s8b.pick.B.filter(x=>x!=null).length, 0);
assert.strictEqual(s8b.deploy.A.filter(x=>x!=null).length + s8b.deploy.B.filter(x=>x!=null).length, 0, '超时未选不应入阵');

// 自动布阵
let s9 = R.start(R.initialState(), now).state;
while (R.currentTurn(s9)) {
  const t = R.currentTurn(s9);
  s9 = R.applyAction(s9,t.side,t.action,nextId(t.op.cat),now,pools).state;
}
const ad = R.autoDeploy(s9, now);
assert.strictEqual(ad.ok,true);
assert.strictEqual(ad.state.phase,'done');
assert.strictEqual(ad.state.deploy.A.filter(x=>x!=null).length,7);

// 暂停 / 恢复
let s10 = R.start(R.initialState(), now).state;
const paused = R.pause(s10, now+30000).state;
assert.strictEqual(paused.timer.running,false);
assert.strictEqual(paused.timer.remaining,30);
const resumed = R.resume(paused, now+60000).state;
assert.strictEqual(resumed.timer.running,true);
assert.strictEqual(R.remaining(resumed, now+60000),30);

// 计分板：导播加分，独立于 BP 流程，分数不为负
let sc = R.initialState();
assert.deepStrictEqual(sc.score, { A: 0, B: 0 });
sc = R.score(sc, 'A', 1, now).state;
assert.strictEqual(sc.score.A, 1);
sc = R.score(sc, 'A', 1, now).state;
assert.strictEqual(sc.score.A, 2);
sc = R.score(sc, 'A', -1, now).state;
assert.strictEqual(sc.score.A, 1);
assert.strictEqual(R.score(sc, 'B', -1, now).state.score.B, 0, '分数不应为负');
assert.strictEqual(R.score(sc, 'C', 1, now).ok, false, '无效阵营应拒绝');
assert.deepStrictEqual(R.scoreReset(sc, now).state.score, { A: 0, B: 0 });

// 龙尊出场动画期间服务端权威暂停计时（180淡入 + 2000展示 + 260淡出）
assert.strictEqual(R.INTRO_PAUSE_MS, 2440);
let si = R.start(R.initialState(), now).state;
const tPause = now + 30000;
assert.strictEqual(R.remaining(si, tPause), 30);
si = R.pauseIntro(si, tPause, R.INTRO_PAUSE_MS);
assert.strictEqual(si.timer.pausedRemaining, 30);
assert.strictEqual(si.timer.pausedUntil, tPause + 2440);
assert.strictEqual(si.timer.deadline, tPause + 2440 + 30000);
assert.strictEqual(R.remaining(si, tPause + 1000), 30, '动画期间倒计时冻结');
assert.strictEqual(R.remaining(si, tPause + 2400), 30, '动画末尾仍冻结');
assert.strictEqual(R.remaining(si, tPause + 2440), 30, '动画结束后从冻结值继续');
assert.strictEqual(R.remaining(si, tPause + 3440), 29, '动画结束后正常递减');
// 同回合连续两场动画：暂停窗口顺延叠加
const si2 = R.pauseIntro(si, tPause + 1000, R.INTRO_PAUSE_MS);
assert.strictEqual(si2.timer.pausedUntil, tPause + 4880);
assert.strictEqual(si2.timer.pausedRemaining, 30);
assert.strictEqual(R.remaining(si2, tPause + 4000), 30);
// 导播手动暂停/恢复应清除动画暂停窗口
const siPaused = R.pause(si2, tPause + 1000).state;
assert.strictEqual(siPaused.timer.pausedUntil, 0);
assert.strictEqual(siPaused.timer.pausedRemaining, undefined);
const siResumed = R.resume(siPaused, tPause + 60000).state;
assert.strictEqual(siResumed.timer.pausedUntil, undefined);
assert.strictEqual(R.remaining(siResumed, tPause + 60000), 30);

console.log('BP rules tests passed (new 17-round rules)');
