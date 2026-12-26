const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBid, evaluatePlayerDice, resolveChallenge } = require('../game/rules');

test('首叫规则与叫1自动转斋', () => {
  const r1 = validateBid(null, { quantity: 3, face: 4, isZhai: false }, 3);
  assert.equal(r1.valid, true);
  assert.deepEqual(r1.normalizedBid, { quantity: 3, face: 4, isZhai: false });

  // 叫 1 点自动视为斋
  const r2 = validateBid(null, { quantity: 2, face: 1, isZhai: false }, 3);
  assert.equal(r2.valid, true);
  assert.equal(r2.normalizedBid.isZhai, true);

  // 超过总骰子数不合法
  const r3 = validateBid(null, { quantity: 11, face: 4, isZhai: false }, 2);
  assert.equal(r3.valid, false);
});

test('飞 -> 飞 与 飞 -> 斋 规则', () => {
  const cur = { quantity: 4, face: 3, isZhai: false };

  // 飞 -> 飞：同数量更大点数合法
  assert.equal(validateBid(cur, { quantity: 4, face: 4, isZhai: false }, 4).valid, true);
  // 飞 -> 飞：同数量同点数不合法
  assert.equal(validateBid(cur, { quantity: 4, face: 3, isZhai: false }, 4).valid, false);
  // 飞 -> 飞：更大数量任意点数合法
  assert.equal(validateBid(cur, { quantity: 5, face: 2, isZhai: false }, 4).valid, true);

  // 飞 -> 斋：同数量即可转斋（包含直接叫 1）
  assert.equal(validateBid(cur, { quantity: 4, face: 3, isZhai: true }, 4).valid, true);
  assert.equal(validateBid(cur, { quantity: 4, face: 1, isZhai: false }, 4).valid, true);
  // 数量更少不允许
  assert.equal(validateBid(cur, { quantity: 3, face: 6, isZhai: true }, 4).valid, false);
});

test('叫斋后加两个数字（+2）可以变回非斋（飞）', () => {
  const curZhai = { quantity: 4, face: 3, isZhai: true };

  // 斋 -> 飞：+1 不够
  const plus1 = validateBid(curZhai, { quantity: 5, face: 6, isZhai: false }, 4);
  assert.equal(plus1.valid, false);

  // 斋 -> 飞：+2 合法！
  const plus2 = validateBid(curZhai, { quantity: 6, face: 2, isZhai: false }, 4);
  assert.equal(plus2.valid, true);
  assert.deepEqual(plus2.normalizedBid, { quantity: 6, face: 2, isZhai: false });

  // 斋 -> 斋：同数量更大点数（1最大）合法
  assert.equal(validateBid(curZhai, { quantity: 4, face: 4, isZhai: true }, 4).valid, true);
  assert.equal(validateBid(curZhai, { quantity: 4, face: 1, isZhai: true }, 4).valid, true);
  assert.equal(validateBid(curZhai, { quantity: 4, face: 2, isZhai: true }, 4).valid, false);
});

test('开盅算牌：飞模式下1点万能，斋模式下1点不万能', () => {
  const dice = [1, 1, 3, 4, 5];

  const feiEval = evaluatePlayerDice(dice, 3, false);
  assert.equal(feiEval.count, 3);
  assert.deepEqual(feiEval.wildIndices, [0, 1]);

  const zhaiEval = evaluatePlayerDice(dice, 3, true);
  assert.equal(zhaiEval.count, 1);
  assert.deepEqual(zhaiEval.wildIndices, []);
});

test('开盅胜负结算正确', () => {
  const players = [
    { id: 'p1', name: '甲', dice: [1, 3, 3, 5, 6] },
    { id: 'p2', name: '乙', dice: [2, 3, 4, 4, 6] }
  ];

  // 飞模式叫 4 个 3：甲有 3 颗(1,3,3)，乙有 1 颗(3)，共 4 颗 -> 叫点成功，开盅者(乙)输
  const resFei = resolveChallenge(
    players,
    { quantity: 4, face: 3, isZhai: false, playerId: 'p1', playerName: '甲' },
    { id: 'p2', name: '乙' }
  );
  assert.equal(resFei.totalCount, 4);
  assert.equal(resFei.bidSucceeded, true);
  assert.equal(resFei.loserId, 'p2');

  // 斋模式叫 4 个 3：甲有 2 颗(3,3)，乙有 1 颗(3)，共 3 颗 -> 叫点失败，叫点者(甲)输
  const resZhai = resolveChallenge(
    players,
    { quantity: 4, face: 3, isZhai: true, playerId: 'p1', playerName: '甲' },
    { id: 'p2', name: '乙' }
  );
  assert.equal(resZhai.totalCount, 3);
  assert.equal(resZhai.bidSucceeded, false);
  assert.equal(resZhai.loserId, 'p1');
});
