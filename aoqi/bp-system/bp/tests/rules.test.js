const R = require('../rules.js');
const assert = require('assert');
const pool = new Set([...Array.from({length:195},(_,i)=>1000+i), ...Array.from({length:195},(_,i)=>2000+i), ...Array.from({length:195},(_,i)=>3000+i)]);
const now = 1000000;

assert.strictEqual(R.ORDER.length, 24);
assert.strictEqual(R.ORDER.filter(x=>x.action==='ban'&&x.side==='A').length,5);
assert.strictEqual(R.ORDER.filter(x=>x.action==='ban'&&x.side==='B').length,5);
assert.strictEqual(R.ORDER.filter(x=>x.action==='pick'&&x.side==='A').length,7);
assert.strictEqual(R.ORDER.filter(x=>x.action==='pick'&&x.side==='B').length,7);
assert.strictEqual(R.ORDER[10].side,'A');
assert.strictEqual(R.ORDER[11].side,'B');
assert.strictEqual(R.ORDER[12].side,'B');
assert.strictEqual(R.ORDER[13].side,'A');

let s = R.start(R.initialState(), now).state;
assert.strictEqual(s.phase,'ban');
assert.strictEqual(R.remaining(s,now),120);
let id = 1000;
for (let i=0;i<24;i++){
  const t = R.currentTurn(s);
  assert(t, 'step '+i+' missing turn');
  if (i === 10) assert.strictEqual(s.phase,'pick','第 11 步起应进入 pick 阶段');
  const res = R.applyAction(s, t.side, t.action, id++, now, pool);
  assert(res.ok, res.error);
  s = res.state;
}
assert.strictEqual(s.phase,'deploy');
assert.strictEqual(s.pick.A.length,7);
assert.strictEqual(s.pick.B.length,7);
assert.strictEqual(s.ban.A.length,5);
assert.strictEqual(s.ban.B.length,5);
assert.strictEqual(s.step,24);
assert.strictEqual(R.currentTurn(s),null);
assert.strictEqual(R.remaining(s,now),120);

// 已用 ID 拒绝
assert.strictEqual(R.applyAction(s,'A','pick',s.pick.A[0],now,pool).ok,false);

// 布阵：A/B 各把 7 只放入 0..6，最后一只落位后结束
for (const side of ['A','B']) {
  s.pick[side].forEach((pid,i) => {
    const res = R.placeDeploy(s, side, pid, i, now);
    assert(res.ok, res.error);
    s = res.state;
  });
}
assert.strictEqual(s.phase,'done');
assert.strictEqual(s.timer.running,false);
assert.strictEqual(R.deployReady(s),true);

// 非己方精灵不可布阵
let s2 = R.start(R.initialState(), now).state;
for (let i=0;i<24;i++){
  const t = R.currentTurn(s2);
  s2 = R.applyAction(s2,t.side,t.action,2000+i,now,pool).state;
}
assert.strictEqual(R.placeDeploy(s2,'A',s2.pick.B[0],0,now).ok,false);

// 交换格位
let r = R.placeDeploy(s2,'A',s2.pick.A[0],0,now);
s2 = r.state;
r = R.placeDeploy(s2,'A',s2.pick.A[0],8,now);
assert.strictEqual(r.ok,true);
assert.strictEqual(r.state.deploy.A[0],null);
assert.strictEqual(r.state.deploy.A[8],s2.pick.A[0]);

// 超时自动推进（BP 阶段）
let s3 = R.start(R.initialState(), now).state;
let seed = 0.42;
const rand = () => seed;
s3.deadline = 0;
const to = R.handleTimeout(s3, now, pool, rand);
assert.strictEqual(to.ok,true);
assert.strictEqual(to.state.step,1);
assert.strictEqual(to.state.ban.A.length,1);

// 超时自动布阵
let s4 = R.start(R.initialState(), now).state;
for (let i=0;i<24;i++){
  const t = R.currentTurn(s4);
  s4 = R.applyAction(s4,t.side,t.action,3000+i,now,pool).state;
}
const ad = R.autoDeploy(s4, now);
assert.strictEqual(ad.ok,true);
assert.strictEqual(ad.state.phase,'done');
assert.strictEqual(ad.state.deploy.A.filter(x=>x!=null).length,7);

// 暂停 / 恢复
let s5 = R.start(R.initialState(), now).state;
const paused = R.pause(s5, now+30000).state;
assert.strictEqual(paused.timer.running,false);
assert.strictEqual(paused.timer.remaining,90);
const resumed = R.resume(paused, now+60000).state;
assert.strictEqual(resumed.timer.running,true);
assert.strictEqual(R.remaining(resumed, now+60000),90);

console.log('BP rules tests passed');
