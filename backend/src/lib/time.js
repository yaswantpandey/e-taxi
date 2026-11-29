'use strict';

// Fixed IST (UTC+05:30, no DST) period boundaries for earnings/dashboard figures.
const IST_OFFSET_MS = 5.5 * 3600 * 1000;
const DAY = 86400000;

function istBounds(nowMs = Date.now()) {
  const local = nowMs + IST_OFFSET_MS;
  const dayStartLocal = Math.floor(local / DAY) * DAY;
  const d = new Date(dayStartLocal); // fields read as UTC == IST wall clock
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const weekStartLocal = dayStartLocal - dow * DAY;
  const monthStartLocal = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const toUtc = (l) => new Date(l - IST_OFFSET_MS);
  return { todayStart: toUtc(dayStartLocal), weekStart: toUtc(weekStartLocal), monthStart: toUtc(monthStartLocal) };
}

module.exports = { istBounds, IST_OFFSET_MS };
