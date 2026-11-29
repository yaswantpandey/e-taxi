import { useState } from 'react';
import GoogleButton from '../components/GoogleButton';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { auth } from '../lib/api';
import AuthShell from '../components/AuthShell';
import { LangToggle, useT } from '../i18n';

const OTHER = { passenger: 'captain', captain: 'passenger' };

// Shared by /passenger/login and /captain/login. Each posts ONLY to its own role's auth endpoint.
export default function RoleLogin({ role }) {
  const t = useT();
  const nav = useNavigate();
  const loc = useLocation();
  const [error, setError] = useState(null);
  const other = OTHER[role];

  async function onGoogle({ credential }) {
    setError(null);
    try {
      const data = await auth.googleLogin(role, credential);
      auth.setSession(role, data);
      nav(loc.state?.from || `/${role}`, { replace: true });
    } catch (e) {
      setError(e);
    }
  }

  return (
    <AuthShell title={t(`login.${role}.title`)} subtitle={t(`login.${role}.subtitle`)} corner={<LangToggle />}>
      <div className="flex justify-center">
        <GoogleButton onSuccess={onGoogle} onError={() => setError({ message: t('login.googleFailed') })} />
      </div>

      {error && (
        <div role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error.message}
          {error.code === 'ROLE_CONFLICT' && error.details?.existingRole && (
            <Link to={`/${error.details.existingRole}/login`} className="mt-2 block font-medium underline">
              {t('login.goTo', { role: t(`role.${error.details.existingRole}`) })}
            </Link>
          )}
        </div>
      )}

      <Link to={`/${other}/login`} className="mt-6 block text-center text-sm text-brand-700 hover:underline">
        {t(`login.${role}.other`)}
      </Link>
    </AuthShell>
  );
}
