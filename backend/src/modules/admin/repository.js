'use strict';

const num = (v) => (v === null || v === undefined ? v : Number(v));
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const REVENUE_STATUSES = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'];

// Admin read models + state changes. Mutations run in a transaction together with the audit row.
function createAdminRepository(db) {
  return {
    async dashboard({ since, todayStart }) {
      const [rides, online, pending, disputes, revenue, newUsers] = await Promise.all([
        db('rides').first(
          db.raw('COUNT(*) AS total'),
          db.raw('COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 END), 0) AS today', [todayStart]),
          db.raw("COALESCE(SUM(CASE WHEN status IN ('SEARCHING','ACCEPTED','ARRIVED','STARTED') THEN 1 END), 0) AS active"),
          db.raw("COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 END), 0) AS completed"),
          db.raw("COALESCE(SUM(CASE WHEN status = 'CANCELLED' THEN 1 END), 0) AS cancelled")),
        db('captain_profiles').where({ is_online: true, approval_status: 'APPROVED' }).count({ n: '*' }).first(),
        db('captain_profiles').where({ approval_status: 'PENDING' }).count({ n: '*' }).first(),
        db('disputes').whereIn('status', ['OPEN', 'IN_REVIEW']).count({ n: '*' }).first(),
        // Revenue = ride fares + cancellation fees actually collected, net of refunds. Top-ups are
        // excluded (they are customer money, counted when spent on a ride).
        db('payments').whereIn('purpose', ['RIDE', 'CANCELLATION_FEE']).whereIn('status', REVENUE_STATUSES).first(
          db.raw('COALESCE(SUM(amount_paise - refunded_paise), 0) AS total'),
          db.raw('COALESCE(SUM(CASE WHEN created_at >= ? THEN amount_paise - refunded_paise END), 0) AS today', [todayStart])),
        db('users').where('created_at', '>=', since).groupBy('role').select('role').count({ n: '*' }),
      ]);
      const byRole = Object.fromEntries(newUsers.map((r) => [r.role, Number(r.n)]));
      return {
        rides: { total: num(rides.total), today: num(rides.today), active: num(rides.active), completed: num(rides.completed), cancelled: num(rides.cancelled) },
        onlineCaptains: num(online.n), pendingApprovals: num(pending.n), openDisputes: num(disputes.n),
        revenue: { totalPaise: num(revenue.total), todayPaise: num(revenue.today) },
        newUsers7d: { passengers: byRole.PASSENGER || 0, captains: byRole.CAPTAIN || 0 },
      };
    },

    listUsers({ role, status, q, limit, offset }) {
      const qb = db('users').orderBy('id', 'desc').limit(limit).offset(offset)
        .select('id', 'public_id', 'name', 'email', 'role', 'status', 'blocked_reason', 'created_at', 'last_login_at');
      if (role) qb.where({ role });
      if (status) qb.where({ status });
      if (q) {
        const like = `%${likeEscape(q)}%`;
        qb.where((w) => w.whereRaw("email LIKE ? ESCAPE '\\\\'", [like]).orWhereRaw("name LIKE ? ESCAPE '\\\\'", [like]));
      }
      return qb;
    },

    // Block also kills every session and forces a captain offline, in one transaction.
    async setUserStatus(userId, { status, reason }, auditFn) {
      return db.transaction(async (trx) => {
        const before = await trx('users').where({ id: userId }).forUpdate().first('status', 'blocked_reason');
        await trx('users').where({ id: userId }).update({ status, blocked_reason: status === 'BLOCKED' ? reason : null });
        if (status === 'BLOCKED') {
          await trx('refresh_tokens').where({ user_id: userId }).whereNull('revoked_at').update({ revoked_at: trx.fn.now(), revoke_reason: 'ADMIN_BLOCK' });
          await trx('captain_profiles').where({ user_id: userId }).update({ is_online: false });
        }
        await auditFn(trx, before);
      });
    },

    listRides({ status, limit, offset }) {
      const qb = db('rides as r').leftJoin('users as p', 'p.id', 'r.passenger_id').leftJoin('users as c', 'c.id', 'r.captain_id')
        .orderBy('r.id', 'desc').limit(limit).offset(offset)
        .select('r.public_id', 'r.status', 'r.payment_method', 'r.payment_status', 'r.est_fare_paise', 'r.final_fare_paise', 'r.cancellation_fee_paise',
          'r.pickup_address', 'r.drop_address', 'r.requested_at', 'r.completed_at', 'r.cancelled_by', 'p.email as passenger_email', 'c.email as captain_email');
      if (status) qb.where('r.status', status);
      return qb;
    },
    rideCounts: async (rideId) => {
      const [o, l] = await Promise.all([
        db('ride_offers').where({ ride_id: rideId }).count({ n: '*' }).first(),
        db('ride_locations').where({ ride_id: rideId }).count({ n: '*' }).first(),
      ]);
      return { offers: num(o.n), trackPoints: num(l.n) };
    },

    listPayments({ status, purpose, limit, offset }) {
      const qb = db('payments as p').join('users as u', 'u.id', 'p.user_id').leftJoin('rides as r', 'r.id', 'p.ride_id')
        .orderBy('p.id', 'desc').limit(limit).offset(offset)
        .select('p.public_id', 'p.purpose', 'p.method', 'p.provider', 'p.amount_paise', 'p.refunded_paise', 'p.status', 'p.provider_order_id', 'p.created_at', 'u.email as user_email', 'r.public_id as ride_public_id');
      if (status) qb.where('p.status', status);
      if (purpose) qb.where('p.purpose', purpose);
      return qb;
    },

    listAuditLogs({ action, targetType, limit, offset }) {
      const qb = db('admin_audit_logs as a').join('users as u', 'u.id', 'a.admin_id').orderBy('a.id', 'desc').limit(limit).offset(offset)
        .select('a.id', 'a.action', 'a.target_type', 'a.target_id', 'a.before_state', 'a.after_state', 'a.ip', 'a.created_at', 'u.email as admin_email');
      if (action) qb.where('a.action', action);
      if (targetType) qb.where('a.target_type', targetType);
      return qb;
    },

    listFareConfigs: (limit) => db('fare_config').orderBy('id', 'desc').limit(limit),
    // New version becomes active atomically; old versions stay for rides/quotes pinned to them.
    async createFareVersion(row, adminId, auditFn) {
      return db.transaction(async (trx) => {
        const before = await trx('fare_config').where({ is_active: true }).forUpdate().first();
        if (before) await trx('fare_config').where({ id: before.id }).update({ is_active: false });
        const [id] = await trx('fare_config').insert({ ...row, is_active: true, created_by: adminId });
        const after = await trx('fare_config').where({ id }).first();
        await auditFn(trx, before, after);
        return after;
      });
    },

    listDisputes({ status, limit, offset }) {
      const qb = db('disputes as d').join('rides as r', 'r.id', 'd.ride_id').join('users as u', 'u.id', 'd.raised_by')
        .orderBy('d.id', 'desc').limit(limit).offset(offset)
        .select('d.public_id', 'd.category', 'd.description', 'd.status', 'd.resolution', 'd.created_at', 'd.resolved_at',
          'r.public_id as ride_public_id', 'r.final_fare_paise', 'r.payment_method', 'u.email as raised_by_email', 'u.role as raised_by_role');
      if (status) qb.where('d.status', status);
      return qb;
    },
    findDispute: (publicId) => db('disputes').where({ public_id: publicId }).first(),
    async resolveDispute(id, { status, resolution, adminId }, auditFn) {
      return db.transaction(async (trx) => {
        const before = await trx('disputes').where({ id }).forUpdate().first('status', 'resolution');
        const n = await trx('disputes').where({ id }).whereIn('status', ['OPEN', 'IN_REVIEW'])
          .update({ status, resolution, resolved_by: adminId, resolved_at: trx.fn.now() });
        if (n !== 1) return false;
        await auditFn(trx, before);
        return true;
      });
    },
    setDisputeInReview: (id) => db('disputes').where({ id, status: 'OPEN' }).update({ status: 'IN_REVIEW' }),
  };
}

module.exports = { createAdminRepository };
