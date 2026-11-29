'use strict';
const { AppError } = require('../../lib/response');

/**
 * Strict ride state machine. Every status change in the system goes through `assertTransition`,
 * and the repository applies it with `WHERE status = <from> AND version = <v>` so concurrent
 * requests can never produce an illegal or double transition.
 *
 *   SEARCHING ──accept──▶ ACCEPTED ──arrive──▶ ARRIVED ──start(OTP)──▶ STARTED ──complete──▶ COMPLETED
 *       │                    │                    │                       │
 *       ├─▶ NO_CAPTAIN       └──────cancel────────┴──▶ CANCELLED ◀──admin─┘
 *       └─cancel──▶ CANCELLED
 */
const TRANSITIONS = Object.freeze({
  SEARCHING: { ACCEPTED: ['SYSTEM'], NO_CAPTAIN: ['SYSTEM'], CANCELLED: ['PASSENGER', 'ADMIN', 'SYSTEM'] },
  ACCEPTED: { ARRIVED: ['CAPTAIN'], CANCELLED: ['PASSENGER', 'CAPTAIN', 'ADMIN'] },
  ARRIVED: { STARTED: ['CAPTAIN'], CANCELLED: ['PASSENGER', 'CAPTAIN', 'ADMIN'] },
  STARTED: { COMPLETED: ['CAPTAIN'], CANCELLED: ['ADMIN'] },
  COMPLETED: {},
  CANCELLED: {},
  NO_CAPTAIN: {},
});

const ACTIVE_STATUSES = ['SEARCHING', 'ACCEPTED', 'ARRIVED', 'STARTED'];
const TERMINAL_STATUSES = ['COMPLETED', 'CANCELLED', 'NO_CAPTAIN'];

function canTransition(from, to, actor) {
  const allowed = TRANSITIONS[from] && TRANSITIONS[from][to];
  return Boolean(allowed && allowed.includes(actor));
}

function assertTransition(from, to, actor) {
  if (!canTransition(from, to, actor)) {
    throw new AppError(409, 'ILLEGAL_RIDE_TRANSITION', `Ride cannot go from ${from.toLowerCase()} to ${to.toLowerCase()}`);
  }
}

// Timestamp column set on entering each status.
const STATUS_TIMESTAMP = { ACCEPTED: 'accepted_at', ARRIVED: 'arrived_at', STARTED: 'started_at', COMPLETED: 'completed_at', CANCELLED: 'cancelled_at' };

module.exports = { TRANSITIONS, ACTIVE_STATUSES, TERMINAL_STATUSES, canTransition, assertTransition, STATUS_TIMESTAMP };
