import { useState } from 'react';
import GoogleButton from '../components/GoogleButton';
import { useNavigate } from 'react-router-dom';
import { auth } from '../lib/api';
import AuthShell from '../components/AuthShell';

// Two-step: Google identity -> TOTP (enroll on first login, verify afterwards). No signup link exists.
export default function AdminLogin() {
  const nav = useNavigate();
  const [mfa, setMfa] = useState(null); // { mfaToken, stage }
  const [enroll, setEnroll] = useState(null); // { otpauthUrl, secret }
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onGoogle({ credential }) {
    setError('');
    try {
      const r = await auth.googleLogin('admin', credential);
      setMfa(r);
      if (r.stage === 'ENROLL') setEnroll(await auth.totpEnroll(r.mfaToken));
    } catch (e) {
      setError(e.message);
    }
  }

  async function onVerify(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await auth.totpVerify(mfa.mfaToken, code);
      auth.setSession('admin', data);
      nav('/admin', { replace: true });
    } catch (err) {
      setError(err.code === 'MFA_SESSION_INVALID' ? 'Session expired. Sign in with Google again.' : err.message);
      if (err.code === 'MFA_SESSION_INVALID') setMfa(null);
    } finally {
      setBusy(false);
      setCode('');
    }
  }

  return (
    <AuthShell title="Admin sign in" subtitle="Restricted area. Two-factor authentication required.">
      {!mfa && (
        <div className="flex justify-center">
          <GoogleButton onSuccess={onGoogle} onError={() => setError('Google sign-in failed')} />
        </div>
      )}

      {mfa && (
        <form onSubmit={onVerify} className="space-y-4">
          {enroll && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-medium">Set up your authenticator app</p>
              <p className="mt-1">Add this key in Google Authenticator / Authy, then enter the 6-digit code.</p>
              <code className="mt-2 block break-all rounded bg-white p-2 text-xs">{enroll.secret}</code>
            </div>
          )}
          <label className="block text-sm font-medium">
            Authentication code
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 tracking-[0.5em] focus:border-brand-500 focus:outline-none"
            />
          </label>
          <button disabled={busy || code.length !== 6} className="w-full rounded-lg bg-brand-600 py-2 font-medium text-white disabled:opacity-50">
            {busy ? 'Verifying…' : 'Verify'}
          </button>
        </form>
      )}

      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    </AuthShell>
  );
}
