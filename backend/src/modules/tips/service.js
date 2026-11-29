'use strict';
const { AppError } = require('../../lib/response');

const TIP_WINDOW_MS = 24 * 3600 * 1000;
const MIN_TIP_PAISE = 1000;

function createTipsService({ tipsRepo, payRepo, rideService, notifier, config, now = () => Date.now() }) {
  return {
    async tip(user, ridePublicId, amountPaise) {
      const ride = await rideService.loadOwned(user, ridePublicId); // passenger of this ride only (404 otherwise)
      if (ride.status !== 'COMPLETED' || !ride.captain_id) throw new AppError(409, 'RIDE_NOT_COMPLETED', 'You can tip only after a completed ride');
      if (now() - new Date(ride.completed_at).getTime() > TIP_WINDOW_MS) throw new AppError(409, 'TIP_WINDOW_CLOSED', 'Tips can be added within 24 hours of the ride');
      if (amountPaise < MIN_TIP_PAISE || amountPaise > config.TIP_MAX_PAISE) throw new AppError(400, 'INVALID_TIP_AMOUNT', 'Tip amount is out of range');
      if (await tipsRepo.findByRide(ride.id)) throw new AppError(409, 'ALREADY_TIPPED', 'You have already tipped for this ride');

      const r = await payRepo.payTip({ ride, passengerId: user.id, captainId: ride.captain_id, amountPaise });
      if (r.status === 'DUPLICATE') throw new AppError(409, 'ALREADY_TIPPED', 'You have already tipped for this ride');
      if (r.status === 'INSUFFICIENT') {
        throw new AppError(402, 'INSUFFICIENT_BALANCE', 'Wallet balance is too low for this tip. Top up and try again.', { balancePaise: r.balancePaise, requiredPaise: amountPaise });
      }
      if (r.status !== 'APPLIED') throw new AppError(409, 'TIP_FAILED', 'Could not add the tip');
      notifier.toUser(user.id, 'wallet:update', { reason: 'TIP', amountPaise: -amountPaise, balancePaise: r.balancePaise });
      notifier.toUser(ride.captain_id, 'tip:received', { rideId: ride.public_id, amountPaise });
      return { tipPaise: amountPaise };
    },
  };
}

module.exports = { createTipsService, TIP_WINDOW_MS, MIN_TIP_PAISE };
