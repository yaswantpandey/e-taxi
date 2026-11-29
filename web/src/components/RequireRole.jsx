import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { auth } from '../lib/api';

// Client-side guard is UX only; the server enforces RBAC on every request.
export default function RequireRole({ role, children }) {
  const [state, setState] = useState(auth.getSession(role) ? 'ok' : 'checking');
  const loc = useLocation();

  useEffect(() => {
    if (state !== 'checking') return;
    // Page reload: memory token is gone, try the refresh cookie once.
    auth.refresh(role).then(() => setState('ok')).catch(() => setState('anon'));
  }, [role, state]);

  if (state === 'checking') return <div className="p-8 text-center text-slate-500">Loading…</div>;
  if (state === 'anon') return <Navigate to={`/${role}/login`} replace state={{ from: loc.pathname }} />;
  return children;
}
