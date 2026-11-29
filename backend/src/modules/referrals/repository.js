'use strict';

const isDup = (e) => e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062);

function createReferralRepository(db) {
  return {
    // Sets the code only if the user has none yet. Returns 'SET' | 'TAKEN' (code collision) | 'HAS_CODE'.
    async setCode(userId, code) {
      try {
        const n = await db('users').where({ id: userId }).whereNull('referral_code').update({ referral_code: code });
        return n === 1 ? 'SET' : 'HAS_CODE';
      } catch (e) {
        if (isDup(e)) return 'TAKEN';
        throw e;
      }
    },
    getCode: async (userId) => ((await db('users').where({ id: userId }).first('referral_code')) || {}).referral_code || null,
    findUserByCode: (code) => db('users').where({ referral_code: code }).first('id', 'role', 'status'),
    setReferredBy: async (userId, referrerId) => (await db('users').where({ id: userId }).whereNull('referred_by').update({ referred_by: referrerId, referred_at: db.fn.now() })) === 1,
    countCompletedRides: async (userId) => Number((await db('rides').where({ passenger_id: userId, status: 'COMPLETED' }).count({ n: '*' }).first()).n),
    async stats(userId) {
      const [referred, earned] = await Promise.all([
        db('users').where({ referred_by: userId }).count({ n: '*' }).first(),
        db('referral_rewards').where({ referrer_id: userId }).sum({ s: 'amount_paise' }).first(),
      ]);
      return { referredCount: Number(referred.n || 0), earnedPaise: Number((earned && earned.s) || 0) };
    },
    findReward: (refereeId) => db('referral_rewards').where({ referee_id: refereeId }).first(),
    // UNIQUE(referee_id): a referee can only ever trigger one reward.
    async insertReward(row) {
      try {
        await db('referral_rewards').insert(row);
        return true;
      } catch (e) {
        if (isDup(e)) return false;
        throw e;
      }
    },
  };
}

module.exports = { createReferralRepository };
