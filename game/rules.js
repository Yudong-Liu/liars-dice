/**
 * 经典酒吧大话骰规则引擎
 * - 每人 5 颗骰子 (1-6)
 * - 默认 1 点万能（飞 / 非斋）
 * - 叫「斋」或直接叫「1 点」后，本局 1 点失效（只算 1 点本身）
 * - 叫斋后，数量至少 +2 可以变回非斋（飞），点数为 2-6
 */

const DICE_PER_PLAYER = 5;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 6;

function rollDice(count = DICE_PER_PLAYER) {
  const result = [];
  for (let i = 0; i < count; i++) {
    result.push(Math.floor(Math.random() * 6) + 1);
  }
  result.sort((a, b) => a - b);
  return result;
}

/**
 * 在同数量下比较点数大小：
 * 飞模式：2 < 3 < 4 < 5 < 6
 * 斋模式：2 < 3 < 4 < 5 < 6 < 1 (1点最大)
 */
function getFaceRank(face, isZhai) {
  if (isZhai && face === 1) return 7;
  return face;
}

/**
 * 校验叫点是否合法
 * @param {object|null} currentBid - { quantity, face, isZhai } 或 null（首叫）
 * @param {object} nextBid - { quantity, face, isZhai }
 * @param {number} playerCount - 当前玩家数 (2-6)
 * @returns {{ valid: boolean, reason?: string, normalizedBid?: { quantity: number, face: number, isZhai: boolean } }}
 */
function validateBid(currentBid, nextBid, playerCount) {
  const maxDice = playerCount * DICE_PER_PLAYER;
  const qty = Number(nextBid.quantity);
  const face = Number(nextBid.face);
  // 叫 1 点自动视为斋
  const isZhai = face === 1 ? true : Boolean(nextBid.isZhai);

  if (!Number.isInteger(qty) || qty < 2 || qty > maxDice) {
    return { valid: false, reason: `数量必须在 2 到 ${maxDice} 之间` };
  }
  if (!Number.isInteger(face) || face < 1 || face > 6) {
    return { valid: false, reason: '点数必须在 1 到 6 之间' };
  }

  const normalizedBid = { quantity: qty, face, isZhai };

  // 本局第一口叫点
  if (!currentBid) {
    return { valid: true, normalizedBid };
  }

  const curQty = currentBid.quantity;
  const curFace = currentBid.face;
  const curZhai = Boolean(currentBid.isZhai);

  // 情况 1：当前是「飞」（非斋）
  if (!curZhai) {
    if (!isZhai) {
      // 飞 -> 飞：数量更大，或同数量点数更大
      if (qty > curQty) return { valid: true, normalizedBid };
      if (qty === curQty && getFaceRank(face, false) > getFaceRank(curFace, false)) {
        return { valid: true, normalizedBid };
      }
      return {
        valid: false,
        reason: `继续叫飞需要数量 > ${curQty}，或同数量点数 > ${curFace}`
      };
    } else {
      // 飞 -> 斋：因为斋不含万能1点，难度严格更高，同数量起即可叫斋
      if (qty >= curQty) {
        return { valid: true, normalizedBid };
      }
      return {
        valid: false,
        reason: `从飞转斋，数量至少需要 ${curQty} 个`
      };
    }
  }

  // 情况 2：当前是「斋」
  if (isZhai) {
    // 斋 -> 斋：数量更大，或同数量点数更大（1点最大）
    if (qty > curQty) return { valid: true, normalizedBid };
    if (qty === curQty && getFaceRank(face, true) > getFaceRank(curFace, true)) {
      return { valid: true, normalizedBid };
    }
    return {
      valid: false,
      reason: `继续叫斋需要数量 > ${curQty}，或同数量点数更大（1点最大）`
    };
  } else {
    // 斋 -> 飞（用户定制经典酒吧规则）：数量至少 +2 才能变回非斋！
    const minQtyToRevert = curQty + 2;
    if (qty >= minQtyToRevert) {
      return { valid: true, normalizedBid };
    }
    return {
      valid: false,
      reason: `叫斋后变回非斋（飞），数量必须至少 +2（至少 ${minQtyToRevert} 个）`
    };
  }
}

/**
 * 计算某个玩家手中符合目标点数的骰子索引与数量
 */
function evaluatePlayerDice(dice, targetFace, isZhai) {
  const effectiveZhai = targetFace === 1 ? true : Boolean(isZhai);
  const matchedIndices = [];
  const wildIndices = [];

  dice.forEach((value, idx) => {
    if (value === targetFace) {
      matchedIndices.push(idx);
    } else if (!effectiveZhai && value === 1) {
      matchedIndices.push(idx);
      wildIndices.push(idx);
    }
  });

  return {
    count: matchedIndices.length,
    matchedIndices,
    wildIndices
  };
}

/**
 * 结算开盅结果
 * @param {Array<{ id: string, name: string, dice: number[] }>} players
 * @param {{ quantity: number, face: number, isZhai: boolean, playerId: string, playerName: string }} currentBid
 * @param {{ id: string, name: string }} challenger
 */
function resolveChallenge(players, currentBid, challenger) {
  let totalCount = 0;
  const breakdown = players.map((p) => {
    const evalResult = evaluatePlayerDice(p.dice, currentBid.face, currentBid.isZhai);
    totalCount += evalResult.count;
    return {
      playerId: p.id,
      playerName: p.name,
      dice: p.dice,
      matchedCount: evalResult.count,
      matchedIndices: evalResult.matchedIndices,
      wildIndices: evalResult.wildIndices
    };
  });

  const bidSucceeded = totalCount >= currentBid.quantity;
  const loserId = bidSucceeded ? challenger.id : currentBid.playerId;
  const loserName = bidSucceeded ? challenger.name : currentBid.playerName;
  const winnerId = bidSucceeded ? currentBid.playerId : challenger.id;
  const winnerName = bidSucceeded ? currentBid.playerName : challenger.name;

  return {
    bid: currentBid,
    challengerId: challenger.id,
    challengerName: challenger.name,
    totalCount,
    bidSucceeded,
    loserId,
    loserName,
    winnerId,
    winnerName,
    breakdown
  };
}

module.exports = {
  DICE_PER_PLAYER,
  MIN_PLAYERS,
  MAX_PLAYERS,
  rollDice,
  getFaceRank,
  validateBid,
  evaluatePlayerDice,
  resolveChallenge
};
