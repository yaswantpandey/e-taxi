import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { getSocket } from '../lib/socket';
import { enablePush, hasPushToken, pushAvailable, pushPermission } from '../lib/push';
import { useT } from '../i18n';

const ago = (iso, t) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return t('notif.justNow');
  if (s < 3600) return t('notif.minAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('notif.hrAgo', { n: Math.floor(s / 3600) });
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

// Header bell: unread badge, paginated dropdown, live 'notification:new' updates and opt-in browser push.
export default function NotificationBell({ role }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [push, setPush] = useState({ available: false, enabled: false, busy: false, err: '' });
  const wrapRef = useRef(null);
  const sentinelRef = useRef(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const loadPage = useCallback(async (reset) => {
    setLoading(true);
    try {
      const last = itemsRef.current[itemsRef.current.length - 1];
      const q = !reset && last ? `?before=${encodeURIComponent(last.id)}` : '';
      const d = await api(role, `/notifications${q}`);
      setItems((cur) => {
        const base = reset ? [] : cur;
        const seen = new Set(base.map((n) => n.id));
        return [...base, ...d.items.filter((n) => !seen.has(n.id))];
      });
      setUnread(d.unreadCount ?? 0);
      setHasMore(d.items.length > 0);
    } catch { /* bell stays usable; retry on next open */ } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => { loadPage(true); }, [loadPage]);

  useEffect(() => {
    const s = getSocket(role);
    const onNew = (n) => {
      setItems((cur) => (cur.some((x) => x.id === n.id) ? cur : [{ ...n, readAt: null }, ...cur]));
      setUnread((u) => u + 1);
    };
    s.on('notification:new', onNew);
    return () => s.off('notification:new', onNew);
  }, [role]);

  useEffect(() => {
    let alive = true;
    pushAvailable().then((ok) => alive && setPush((p) => ({ ...p, available: ok, enabled: ok && pushPermission() === 'granted' && hasPushToken(role) })));
    return () => { alive = false; };
  }, [role]);

  // Close on outside click / Esc.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  // Infinite scroll: load the next page when the sentinel scrolls into view.
  useEffect(() => {
    if (!open || !hasMore || !sentinelRef.current) return undefined;
    const io = new IntersectionObserver((entries) => { if (entries[0].isIntersecting && !loading) loadPage(false); });
    io.observe(sentinelRef.current);
    return () => io.disconnect();
  }, [open, hasMore, loading, loadPage, items.length]);

  async function markRead(ids) {
    try {
      const d = await api(role, '/notifications/read', { method: 'POST', body: ids ? { ids } : {} });
      const now = new Date().toISOString();
      setItems((cur) => cur.map((n) => (!ids || ids.includes(n.id) ? { ...n, readAt: n.readAt || now } : n)));
      setUnread(d.unreadCount ?? 0);
    } catch { /* ignore */ }
  }

  async function turnOnPush() {
    setPush((p) => ({ ...p, busy: true, err: '' }));
    try {
      await enablePush(role);
      setPush((p) => ({ ...p, busy: false, enabled: true }));
    } catch (e) {
      setPush((p) => ({ ...p, busy: false, err: e.code === 'PERMISSION_DENIED' ? t('notif.pushDenied') : t('notif.pushFailed') }));
    }
  }

  return (
    <div ref={wrapRef} className="relative print:hidden">
      <button onClick={() => setOpen((o) => !o)} aria-label={t('notif.title')} aria-expanded={open}
        className="relative rounded-lg border px-2.5 py-1.5 text-sm hover:bg-slate-100">
        <span aria-hidden>🔔</span>
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-[18px] text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-[1500] mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border bg-white shadow-xl">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h2 className="font-semibold">{t('notif.title')}</h2>
            <button disabled={unread === 0} onClick={() => markRead()} className="text-xs text-brand-700 hover:underline disabled:opacity-40">{t('notif.markAll')}</button>
          </div>
          {push.available && !push.enabled && (
            <div className="border-b bg-brand-50 px-4 py-2 text-sm">
              <button disabled={push.busy || pushPermission() === 'denied'} onClick={turnOnPush}
                className="w-full rounded-lg bg-brand-600 py-1.5 font-medium text-white disabled:opacity-40">
                {push.busy ? t('common.pleaseWait') : t('notif.enablePush')}
              </button>
              {(push.err || pushPermission() === 'denied') && <p className="mt-1 text-xs text-red-700">{push.err || t('notif.pushDenied')}</p>}
            </div>
          )}
          <ul className="max-h-96 divide-y overflow-y-auto">
            {items.length === 0 && !loading && <li className="p-4 text-center text-sm text-slate-500">{t('notif.empty')}</li>}
            {items.map((n) => (
              <li key={n.id}>
                <button onClick={() => !n.readAt && markRead([n.id])} className={`block w-full px-4 py-3 text-left text-sm hover:bg-slate-50 ${n.readAt ? '' : 'bg-brand-50/60'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <p className={n.readAt ? 'font-medium text-slate-700' : 'font-semibold'}>{n.title}</p>
                    <span className="shrink-0 text-[11px] text-slate-400">{ago(n.createdAt, t)}</span>
                  </div>
                  {n.body && <p className="mt-0.5 text-slate-600">{n.body}</p>}
                </button>
              </li>
            ))}
            {hasMore && items.length > 0 && (
              <li ref={sentinelRef} className="p-3 text-center">
                <button disabled={loading} onClick={() => loadPage(false)} className="text-xs text-brand-700 hover:underline disabled:opacity-40">
                  {loading ? t('common.loading') : t('common.loadMore')}
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
