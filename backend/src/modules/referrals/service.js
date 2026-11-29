'use strict';
const crypto = require('crypto');
const { AppError } = require('../../lib/response');
const logger = require('../../lib/logger');

const APPLY_WINDOW_MS = 7 * 86400000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const newCode = () => Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');

function createReferralService({ referralRepo, userRepo, payRepo, notifier, config, now = () => Date.now() }) {
  const reward = config.REFERRAL_REWARD_PAISE;

  async function ensureCode(userId) {
    for (let i = 0; i < 5; i++) {
      const existing = await referralRepo.getCode(userId);
      if (existing) return existing;
      await referralRepo.setCode(userId, newCode()); // 'TAKEN' (collision) just retries with a new code
    }
    const code = await referralRepo.getCode(userId);
    if (!code) throw new AppError(503, 'REFERRAL_UNAVAILABLE', 'Could not create a referral code. Try again.');
    return code;
  }

  return {
    async summary(user) {
      const [code, stats] = await Promise.all([ensureCode(user.id), referralRepo.stats(user.id)]);
      return { code, rewardPaise: reward, referredCount: stats.referredCount, earnedPaise: stats.earnedPaise };
    },

    async apply(user, rawCode) {
      const invalid = (msg) => new AppError(400, 'REFERRAL_INVALID', msg);
      const code = String(rawCode).trim().toUpperCase();
      const me = await userRepo.findUserById(user.id);
      if (me.referred_by) throw new AppError(409, 'REFERRAL_ALREADY_APPLIED', 'A referral code is already applied to your account');
      if (me.created_at && now() - new Date(me.created_at).getTime() > APPLY_WINDOW_MS) throw invalid('Referral codes can be applied within 7 days of signing up');
      if ((await referralRepo.countCompletedRides(user.id)) > 0) throw invalid('Referral codes can be applied before your first ride');
      const referrer = await referralRepo.findUserByCode(code);
      if (!referrer || referrer.status !== 'ACTIVE' || referrer.role !== 'PASSENGER') throw invalid('This referral code is not valid');
      if (referrer.id === user.id) throw invalid('You cannot use your own referral code');
      if (!(await referralRepo.setReferredBy(user.id, referrer.id))) throw new AppError(409, 'REFERRAL_ALREADY_APPLIED', 'A referral code is already applied to your account');
      return { ok: true };
    },

    // Completion hook. Reward row (UNIQUE referee) + idempotent wallet credits keyed by the referee,
    // so replays or retries can never pay twice. A failed credit is retried on the next completion.
    async onRideCompleted(ride) {
      if (reward <= 0) return;
      const referee = await userRepo.findUserById(ride.passenger_id);
      if (!referee || !referee.referred_by) return;
      let row = await referralRepo.findReward(referee.id);
      if (!row) {
        if ((await referralRepo.countCompletedRides(referee.id)) !== 1) return; // only the first completed ride
        await referralRepo.insertReward({ referrer_id: referee.referred_by, referee_id: referee.id, ride_id: ride.id, amount_paise: reward });
        row = await referralRepo.findReward(referee.id);
        if (!row) return;
      }
      const refId = `referee:${referee.public_id}`;
      for (const userId of [row.referrer_id, row.referee_id]) {
        const r = await payRepo.creditReward({ userId, amountPaise: Number(row.amount_paise), reason: 'REFERRAL', refType: 'referral', refId });
        if (r.status === 'APPLIED') notifier.toUser(userId, 'wallet:update', { reason: 'REFERRAL', amountPaise: Number(row.amount_paise), balancePaise: r.balancePaise });
        else if (r.status !== 'DUPLICATE') logger.warn({ userId, status: r.status }, 'referral credit not applied');
      }
    },
  };
}

module.exports = { createReferralService, APPLY_WINDOW_MS };
