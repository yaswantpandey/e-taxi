'use strict';
const { AppError } = require('../../lib/response');

// Server-side Firebase ID token verification: signature (Google securetoken JWKS), exp,
// aud = our Firebase project, iss = securetoken.google.com/<project>. Only needs the project ID.
// Users are keyed by their Google account ID (not the Firebase UID) so existing rows keep matching.
function createGoogleVerifier(projectId) {
  let auth;
  return async function verifyIdToken(idToken) {
    if (!projectId) throw new AppError(500, 'AUTH_NOT_CONFIGURED', 'Sign-in is not configured');
    if (!auth) {
      // Lazy-loaded: firebase-admin is heavy and tests inject a fake verifier instead.
      const { initializeApp, getApps } = require('firebase-admin/app');
      const { getAuth } = require('firebase-admin/auth');
      const name = `firebase-${projectId}`;
      const app = getApps().find((a) => a.name === name) || initializeApp({ projectId }, name);
      auth = getAuth(app);
    }
    let payload;
    try {
      payload = await auth.verifyIdToken(idToken);
    } catch {
      throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google sign-in could not be verified');
    }
    const googleSub = payload?.firebase?.sign_in_provider === 'google.com' && payload.firebase.identities?.['google.com']?.[0];
    if (!googleSub) {
      throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google sign-in could not be verified');
    }
    if (payload.email_verified !== true || !payload.email) {
      throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Your Google email address is not verified');
    }
    return {
      sub: String(googleSub),
      email: payload.email.toLowerCase(),
      name: (payload.name || payload.email.split('@')[0]).slice(0, 120),
      picture: payload.picture && payload.picture.startsWith('https://') ? payload.picture.slice(0, 500) : null,
    };
  };
}

module.exports = { createGoogleVerifier };
