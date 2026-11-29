'use strict';
const logger = require('../../lib/logger');

/**
 * Periodic housekeeping (runs in-process every hour; move to a cron/worker when scaling out):
 *  - purge expired/revoked refresh tokens (keeps the session table small; nothing reusable remains)
 *  - expire stale ride offers left OFFERED after a restart
 *  - privacy: delete raw GPS trails of finished rides older than LOCATION_RETENTION_DAYS
 *  - drop processed webhook replay markers older than 30 days
 */
function createMaintenance(db, { locationRetentionDays }) {
  async function run(now = new Date()) {
    const day = 86400000;
    const results = {};
    results.refreshTokens = await db('refresh_tokens')
      .where('expires_at', '<', new Date(now.getTime() - day))
      .orWhere('revoked_at', '<', new Date(now.getTime() - 7 * day))
      .del();
    results.staleOffers = await db('ride_offers').where({ status: 'OFFERED' }).where('expires_at', '<', now).update({ status: 'EXPIRED' });
    results.locations = await db('ride_locations')
      .whereIn('ride_id', db('rides').select('id').whereIn('status', ['COMPLETED', 'CANCELLED', 'NO_CAPTAIN'])
        .where('updated_at', '<', new Date(now.getTime() - locationRetentionDays * day)))
      .del();
    results.webhookEvents = await db('payment_webhook_events').where('received_at', '<', new Date(now.getTime() - 30 * day)).del();
    return results;
  }

  let timer = null;
  return {
    run,
    start(intervalMs = 3600000) {
      const tick = () => run().then((r) => logger.info({ maintenance: r }, 'maintenance done')).catch((e) => logger.error({ err: e }, 'maintenance failed'));
      timer = setInterval(tick, intervalMs);
      timer.unref();
      setTimeout(tick, 30000).unref();
    },
    stop: () => timer && clearInterval(timer),
  };
}

module.exports = { createMaintenance };
