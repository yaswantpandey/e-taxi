'use strict';
const express = require('express');
const { createAuthRouter } = require('../modules/auth/routes');
const { createAdminsRouter } = require('../modules/admin/admins.routes');
const { createAdminRouter } = require('../modules/admin/routes');
const { createAdminFeaturesRouter } = require('../modules/admin/features.routes');
const { createCaptainRouter } = require('../modules/captain/routes');
const { createAdminCaptainsRouter } = require('../modules/captain/admin.routes');
const { createFilesRouter } = require('../modules/files/routes');
const { createPassengerMapsRouter, createCaptainMapsRouter } = require('../modules/maps/routes');
const { createPassengerRidesRouter, createCaptainRidesRouter } = require('../modules/rides/routes');
const { createPassengerPaymentsRouter, createCaptainPaymentsRouter } = require('../modules/payments/routes');
const { createPassengerTripsRouter, createCaptainTripsRouter } = require('../modules/trips/routes');
const { createPassengerPromosRouter, createAdminPromosRouter } = require('../modules/promos/routes');
const { createPassengerPlacesRouter } = require('../modules/places/routes');
const { createPassengerScheduledRouter } = require('../modules/scheduled/routes');
const { createPassengerSafetyRouter, createCaptainSafetyRouter, createAdminSafetyRouter } = require('../modules/safety/routes');
const { createPassengerReferralRouter } = require('../modules/referrals/routes');
const { createChatRouter } = require('../modules/chat/routes');
const { createNotificationsRouter } = require('../modules/notifications/routes');
const { createLanguageRouter } = require('../modules/notifications/language.routes');
const { createPassengerTipsRouter } = require('../modules/tips/routes');
const { createCaptainGoalsRouter } = require('../modules/goals/routes');
const { apiLimiter } = require('../middleware/rateLimit');

// Three isolated namespaces. Everything outside /auth requires a token whose audience AND
// DB role match the namespace, so a passenger token can never reach captain or admin handlers.
function mountRoleNamespaces(app, deps) {
  const { authenticate } = deps;

  const passenger = express.Router();
  passenger.use('/auth', createAuthRouter('PASSENGER', deps));
  passenger.use(authenticate('PASSENGER'));
  passenger.use(createPassengerMapsRouter(deps));
  passenger.use(createPassengerRidesRouter(deps));
  passenger.use(createPassengerPaymentsRouter(deps));
  passenger.use(createPassengerTripsRouter(deps));
  passenger.use(createPassengerPromosRouter(deps));
  passenger.use(createPassengerPlacesRouter(deps));
  passenger.use(createPassengerScheduledRouter(deps));
  passenger.use(createPassengerSafetyRouter(deps));
  passenger.use(createPassengerReferralRouter(deps));
  passenger.use(createChatRouter(deps));
  passenger.use(createNotificationsRouter(deps));
  passenger.use(createLanguageRouter(deps));
  passenger.use(createPassengerTipsRouter(deps));

  const captain = express.Router();
  captain.use('/auth', createAuthRouter('CAPTAIN', deps));
  captain.use(authenticate('CAPTAIN'));
  captain.use(createCaptainRouter(deps));
  captain.use(createCaptainMapsRouter(deps));
  captain.use(createCaptainRidesRouter(deps));
  captain.use(createCaptainPaymentsRouter(deps));
  captain.use(createCaptainTripsRouter(deps));
  captain.use(createCaptainSafetyRouter(deps));
  captain.use(createChatRouter(deps));
  captain.use(createNotificationsRouter(deps));
  captain.use(createLanguageRouter(deps));
  captain.use(createCaptainGoalsRouter(deps));

  const admin = express.Router();
  admin.use('/auth', createAuthRouter('ADMIN', deps));
  admin.use(authenticate('ADMIN'));
  admin.use('/admins', createAdminsRouter(deps));
  admin.use(createAdminCaptainsRouter(deps));
  admin.use(createAdminRouter(deps));
  admin.use(createAdminPromosRouter(deps));
  admin.use(createAdminSafetyRouter(deps));
  admin.use(createAdminFeaturesRouter(deps));

  app.use('/api/passenger', apiLimiter(), passenger);
  app.use('/api/captain', apiLimiter(), captain);
  app.use('/api/admin', apiLimiter(), admin);
  app.use('/api/files', apiLimiter(), createFilesRouter(deps));
}

module.exports = { mountRoleNamespaces };
