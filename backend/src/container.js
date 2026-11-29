'use strict';
const { createAuthRepository } = require('./modules/auth/repository');
const { createTokenService } = require('./modules/auth/tokens');
const { createGoogleVerifier } = require('./modules/auth/google');
const { createAuthService } = require('./modules/auth/service');
const { createAuthenticate } = require('./middleware/authenticate');
const { createAuditService } = require('./modules/admin/audit.service');
const { createCaptainRepository } = require('./modules/captain/repository');
const { createCaptainService } = require('./modules/captain/service');
const { createLocalStorage } = require('./lib/storage');
const { createSignedUrls } = require('./lib/signedUrl');
const { createNominatimGeocoder } = require('./modules/maps/providers/nominatim');
const { createOsrmRouter } = require('./modules/maps/providers/osrm');
const { createPhotonGeocoder } = require('./modules/maps/providers/photon');
const { createFallbackGeocoder, createFallbackRouter } = require('./modules/maps/providers/fallback');
const { createMapsService } = require('./modules/maps/service');
const { createFareRepository } = require('./modules/fare/repository');
const { createFareService } = require('./modules/fare/service');
const { createRideRepository } = require('./modules/rides/repository');
const { createRideService } = require('./modules/rides/service');
const { createMatcher } = require('./modules/rides/matching');
const { createRideOtp } = require('./modules/rides/otp');
const { createLocationGuard } = require('./modules/rides/locationGuard');
const { createDeferredNotifier } = require('./sockets');
const { createRazorpay } = require('./modules/payments/razorpay');
const { createPaymentRepository } = require('./modules/payments/repository');
const { createPaymentService } = require('./modules/payments/service');
const { createTripsRepository } = require('./modules/trips/repository');
const { createTripsService } = require('./modules/trips/service');
const { createAdminRepository } = require('./modules/admin/repository');
const { createAdminService } = require('./modules/admin/service');
const { createAdminFeaturesRepository } = require('./modules/admin/features.repository');
const { createAdminFeaturesService } = require('./modules/admin/features.service');
const { createPromoRepository } = require('./modules/promos/repository');
const { createPromoService } = require('./modules/promos/service');
const { createPlacesRepository } = require('./modules/places/repository');
const { createPlacesService } = require('./modules/places/service');
const { createScheduledRepository } = require('./modules/scheduled/repository');
const { createScheduledService } = require('./modules/scheduled/service');
const { createScheduledDispatcher } = require('./modules/scheduled/dispatcher');
const { createSafetyRepository } = require('./modules/safety/repository');
const { createSafetyService } = require('./modules/safety/service');
const { createReferralRepository } = require('./modules/referrals/repository');
const { createReferralService } = require('./modules/referrals/service');
const { createChatRepository } = require('./modules/chat/repository');
const { createChatService } = require('./modules/chat/service');
const { createNotificationsRepository, createPushTokensRepository } = require('./modules/notifications/repository');
const { createNotificationService } = require('./modules/notifications/service');
const { createPushSender } = require('./modules/notifications/push');
const { createTipsRepository } = require('./modules/tips/repository');
const { createTipsService } = require('./modules/tips/service');
const { createGoalsRepository } = require('./modules/goals/repository');
const { createGoalsService } = require('./modules/goals/service');
const logger = require('./lib/logger');

// Composition root. Tests inject in-memory repos, fake providers, a manual scheduler and a
// recording notifier via `overrides`. Knex connects lazily, so building it without a DB is harmless.
function buildContainer(config, overrides = {}) {
  const now = overrides.now || (() => Date.now());
  const db = overrides.db || require('./db/knex');
  const repo = overrides.repo || createAuthRepository(db);
  const verifyGoogle = overrides.verifyGoogle || createGoogleVerifier(config.FIREBASE_PROJECT_ID);
  const tokens = createTokenService(config);
  const authService = createAuthService({ repo, verifyGoogle, tokens, config, now: overrides.now });
  const audit = overrides.audit || createAuditService(db);
  const storage = overrides.storage || createLocalStorage(config.UPLOAD_DIR);
  const signedUrls = createSignedUrls(config.SIGNED_URL_SECRET, { now: overrides.now });
  const captainRepo = overrides.captainRepo || createCaptainRepository(db);
  const availabilityHooks = {};
  const captainService = createCaptainService({ captainRepo, userRepo: repo, storage, signedUrls, audit, availabilityHooks });

  const ua = config.MAPS_USER_AGENT;
  const geocoder = overrides.geocoder || createFallbackGeocoder([
    createNominatimGeocoder({ baseUrl: config.NOMINATIM_BASE_URL, userAgent: ua }),
    config.PHOTON_BASE_URL && createPhotonGeocoder({ baseUrl: config.PHOTON_BASE_URL, userAgent: ua }),
  ]);
  const router = overrides.router || createFallbackRouter([
    createOsrmRouter({ baseUrl: config.OSRM_BASE_URL, userAgent: ua }),
    config.OSRM_FALLBACK_BASE_URL && createOsrmRouter({ baseUrl: config.OSRM_FALLBACK_BASE_URL, userAgent: ua, name: 'osrm-fallback' }),
  ]);
  const maps = createMapsService({ geocoder, router, maxRideKm: config.MAX_RIDE_KM });
  const fareRepo = overrides.fareRepo || createFareRepository(db);
  const fareService = createFareService({ fareRepo, maps, config });

  const rideRepo = overrides.rideRepo || createRideRepository(db);
  // Tests that inject an in-memory auth repo but not the batch-3 repos get none of those Knex repos
  // (socket-only notifications, no tips/destination lookups), so they never touch a database.
  const memoryRepos = Boolean(overrides.repo);
  const knexUnlessMemory = (create) => (memoryRepos ? null : create(db));
  const notificationsRepo = overrides.notificationsRepo || knexUnlessMemory(createNotificationsRepository);
  const pushTokensRepo = overrides.pushTokensRepo || knexUnlessMemory(createPushTokensRepository);
  const tipsRepo = overrides.tipsRepo || knexUnlessMemory(createTipsRepository);
  const goalsRepo = overrides.goalsRepo || knexUnlessMemory(createGoalsRepository);
  const push = createPushSender({ serviceAccountFile: config.FIREBASE_SERVICE_ACCOUNT_FILE, messaging: overrides.pushMessaging });
  const notificationService = createNotificationService({
    inner: overrides.notifier || createDeferredNotifier(), notificationsRepo, pushTokensRepo, push, userRepo: repo, rideRepo, now,
  });
  const notifier = notificationService.notifier;
  const captainFilter = goalsRepo ? (captainId, ride) => goalsService.acceptsRide(captainId, ride) : undefined;
  const matcher = createMatcher({ rideRepo, notifier, config, captainFilter, scheduler: overrides.scheduler, now });
  const locationGuard = createLocationGuard({ now, onFlag: (captainId, reason) => logger.warn({ captainId, reason }, 'location spoofing suspected') });
  const paymentHooks = {};
  const completionHooks = [];
  const tripsRepo = overrides.tripsRepo || createTripsRepository(db);
  const promoRepo = overrides.promoRepo || createPromoRepository(db);
  const promoService = createPromoService({ promoRepo, audit, now });
  const rideService = createRideService({
    rideRepo, userRepo: repo, captainRepo, fareRepo, fareService, maps, matcher, notifier,
    otp: createRideOtp(config.DATA_ENCRYPTION_KEY), locationGuard, now, paymentHooks,
    tripsRepo, tipsRepo, promos: promoService, completionHooks,
  });
  availabilityHooks.hasActiveRide = async (captainId) => Boolean(await rideRepo.findActiveRideForCaptain(captainId));
  availabilityHooks.onOffline = (captainId) => rideService.onCaptainOffline(captainId);

  const razorpay = overrides.razorpay || createRazorpay({ keyId: config.RAZORPAY_KEY_ID, keySecret: config.RAZORPAY_KEY_SECRET, webhookSecret: config.RAZORPAY_WEBHOOK_SECRET });
  const payRepo = overrides.payRepo || createPaymentRepository(db, { walletMaxPaise: config.WALLET_MAX_BALANCE_PAISE });
  const paymentService = createPaymentService({ payRepo, rideRepo, razorpay, notifier, config });
  paymentHooks.onRideCompleted = (ride) => paymentService.onRideCompleted(ride);
  paymentHooks.onRideCancelled = (ride) => paymentService.onRideCancelled(ride);

  const tripsService = createTripsService({ tripsRepo, rideRepo, userRepo: repo, captainRepo, tipsRepo, notifier, now });
  const tipsService = createTipsService({ tipsRepo, payRepo, rideService, notifier, config, now });
  const goalsService = createGoalsService({ goalsRepo, tripsRepo, tipsRepo, config, now });
  if (goalsRepo) completionHooks.push((ride) => goalsService.onRideCompleted(ride));
  const adminRepo = overrides.adminRepo || createAdminRepository(db);
  const safetyRepo = overrides.safetyRepo || createSafetyRepository(db);
  const safetyService = createSafetyService({ safetyRepo, rideService, rideRepo, userRepo: repo, captainRepo, locationGuard, notifier, audit, now });
  const adminService = createAdminService({ adminRepo, tripsRepo, userRepo: repo, rideRepo, rideService, payRepo, razorpay, notifier, audit, safetyRepo, now });
  const adminFeaturesRepo = overrides.adminFeaturesRepo || createAdminFeaturesRepository(db);
  const adminFeaturesService = createAdminFeaturesService({ adminFeaturesRepo, rideRepo, notifier, audit, now });

  const referralRepo = overrides.referralRepo || createReferralRepository(db);
  const referralService = createReferralService({ referralRepo, userRepo: repo, payRepo, notifier, config, now });
  completionHooks.push((ride) => referralService.onRideCompleted(ride));

  const placesRepo = overrides.placesRepo || createPlacesRepository(db);
  const placesService = createPlacesService({ placesRepo });
  const chatRepo = overrides.chatRepo || createChatRepository(db);
  const chatService = createChatService({ chatRepo, rideService, notifier, now });

  const bookingHooks = overrides.bookingHooks || { beforeBook: (user, method, fare) => paymentService.beforeBook(user, method, fare) };
  const scheduledRepo = overrides.scheduledRepo || createScheduledRepository(db);
  const scheduledService = createScheduledService({ scheduledRepo, promos: promoService, now });
  // Built here, started only by server.js (or explicitly by a test).
  const scheduledDispatcher = createScheduledDispatcher({
    scheduledRepo, rideService, rideRepo, userRepo: repo, notifier, bookingHooks, config, scheduler: overrides.scheduler, now,
  });

  return {
    config, db, repo, tokens, authService, audit, storage, signedUrls, captainRepo, captainService,
    maps, fareRepo, fareService, notifier, rideRepo, matcher, locationGuard, rideService,
    razorpay, payRepo, paymentService, tripsRepo, tripsService, adminRepo, adminService, adminFeaturesRepo, adminFeaturesService,
    promoRepo, promoService, safetyRepo, safetyService, referralRepo, referralService, placesRepo, placesService,
    chatRepo, chatService, scheduledRepo, scheduledService, scheduledDispatcher, bookingHooks,
    notificationsRepo, pushTokensRepo, notificationService, tipsRepo, tipsService, goalsRepo, goalsService,
    authenticate: createAuthenticate({ tokens, repo }),
  };
}

module.exports = { buildContainer };
