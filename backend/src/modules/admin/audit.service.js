'use strict';

// Append-only (DB triggers block UPDATE/DELETE). Called for every state-changing admin action.
function createAuditService(db) {
  return {
    async record(req, { action, targetType, targetId = null, before = null, after = null }, trx) {
      await (trx || db)('admin_audit_logs').insert({
        admin_id: req.user.id,
        action,
        target_type: targetType,
        target_id: targetId === null ? null : String(targetId),
        before_state: before === null ? null : JSON.stringify(before),
        after_state: after === null ? null : JSON.stringify(after),
        ip: req.ip ? String(req.ip).slice(0, 45) : null,
        user_agent: (req.get('user-agent') || '').slice(0, 255) || null,
        request_id: typeof req.id === 'string' && req.id.length === 36 ? req.id : null,
      });
    },
  };
}

module.exports = { createAuditService };
