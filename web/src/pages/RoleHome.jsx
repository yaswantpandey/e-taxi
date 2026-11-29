import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, auth } from '../lib/api';
import { disablePush } from '../lib/push';
import NotificationBell from '../components/NotificationBell';
import { LangToggle, hasStoredLanguage, syncLanguage, useI18n } from '../i18n';

// Shared role layout: header with identity, notifications, language and logout. Page content is passed as children.
export default function RoleHome({ role, children }) {
  const nav = useNavigate();
  const { t, lang, setLang } = useI18n();
  const [me, setMe] = useState(null);
  const endUser = role === 'passenger' || role === 'captain';

  useEffect(() => {
    api(role, '/auth/me').then((d) => setMe(d.user)).catch(() => nav(`/${role}/login`, { replace: true }));
  }, [role, nav]);

  // A language picked on this device wins; otherwise adopt the one saved on the account.
  useEffect(() => {
    if (!me || !endUser) return;
    if (!hasStoredLanguage() && (me.lang === 'hi' || me.lang === 'en') && me.lang !== lang) setLang(me.lang);
    else if (me.lang !== lang) syncLanguage(role, lang);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);

  async function logout() {
    if (endUser) await disablePush(role);
    await auth.logout(role).catch(() => {});
    nav(`/${role}/login`, { replace: true });
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b bg-white/90 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3">
          <h1 className="truncate font-semibold">⚡ E-Taxi · {endUser ? t(`role.${role}`) : <span className="capitalize">{role}</span>}</h1>
          <div className="flex items-center gap-2 sm:gap-3">
            {me && <span className="hidden text-sm text-slate-600 sm:inline">{me.name}</span>}
            {endUser && <LangToggle role={role} />}
            {endUser && me && <NotificationBell role={role} />}
            <button onClick={logout} className="rounded-lg border px-3 py-1.5 text-sm hover:bg-slate-100">{endUser ? t('common.logout') : 'Log out'}</button>
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}
