'use strict';
const { AppError } = require('../../lib/response');
const { istBounds, IST_OFFSET_MS } = require('../../lib/time');
const { haversineM } = require('../maps/service');

const istDate = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);

function createGoalsService({ goalsRepo, tripsRepo, tipsRepo, config, now = () => Date.now() }) {
  const limit = config.DEST_FILTER_DAILY_USES;
  const usesLeft = (p) => Math.max(0, limit - (p && p.dest_uses_date === istDate(now()) ? p.dest_uses_count : 0));
  const destination = (p) => (p && p.dest_lat !== null && p.dest_lat !== undefined
    ? { lat: p.dest_lat, lng: p.dest_lng, address: p.dest_address || null, radiusM: p.dest_radius_m, active: Boolean(p.dest_active) }
    : null);

  async function preferences(user) {
    const p = await goalsRepo.get(user.id);
    return { dailyGoalPaise: p && p.daily_goal_paise !== undefined ? p.daily_goal_paise : null, destination: destination(p), destUsesLeft: usesLeft(p) };
  }

  // True when the captain should be offered this ride (no active filter, or drop inside the radius).
  async function acceptsRide(captainId, ride) {
    const p = await goalsRepo.get(captainId);
    if (!p || !p.dest_active) return true;
    return haversineM({ lat: ride.drop_lat, lng: ride.drop_lng }, { lat: p.dest_lat, lng: p.dest_lng }) <= p.dest_radius_m;
  }

  return {
    preferences,
    acceptsRide,
    async updatePreferences(user, { dailyGoalPaise }) {
      if (dailyGoalPaise !== undefined) await goalsRepo.setGoal(user.id, dailyGoalPaise);
      return preferences(user);
    },
    async activateDestination(user, dest) {
      const r = await goalsRepo.activateDestination(user.id, dest, istDate(now()), limit);
      if (r.status === 'LIMIT') throw new AppError(429, 'DEST_LIMIT', `You can set a destination ${limit} times a day`);
      return preferences(user);
    },
    async deactivateDestination(user) {
      await goalsRepo.deactivateDestination(user.id);
      return preferences(user);
    },
    // Completion hook: reaching the chosen destination switches the filter off.
    async onRideCompleted(ride) {
      if (!ride.captain_id) return;
      const p = await goalsRepo.get(ride.captain_id);
      if (p && p.dest_active && haversineM({ lat: ride.drop_lat, lng: ride.drop_lng }, { lat: p.dest_lat, lng: p.dest_lng }) <= p.dest_radius_m) {
        await goalsRepo.deactivateDestination(ride.captain_id);
      }
    },
    async goalProgress(user) {
      const t = now();
      const { todayStart } = istBounds(t);
      const [s, tips, p] = await Promise.all([tripsRepo.earningsSummary(user.id, istBounds(t)), tipsRepo ? tipsRepo.captainTotals(user.id, todayStart) : { total: 0, since: 0 }, goalsRepo.get(user.id)]);
      const goal = p && p.daily_goal_paise ? p.daily_goal_paise : null;
      const earned = Number(s.today || 0);
      return {
        date: istDate(t), earnedTodayPaise: earned, tipsTodayPaise: tips.since, ridesToday: Number(s.today_trips || 0), dailyGoalPaise: goal,
        percent: goal ? Math.min(100, Math.round(((earned + tips.since) / goal) * 100)) : null,
      };
    },
  };
}

module.exports = { createGoalsService, istDate };
