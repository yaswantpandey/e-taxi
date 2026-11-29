import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dt, Pager, Msg } from '../../lib/format';
import StatusBadge from '../../components/StatusBadge';

export default function Users() {
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page), limit: '25' });
    if (role) p.set('role', role);
    if (status) p.set('status', status);
    if (query.length >= 2) p.set('q', query);
    setItems((await api('admin', `/users?${p}`)).items);
  }, [role, status, query, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  async function toggle(u) {
    setMsg(null);
    try {
      if (u.status === 'ACTIVE') {
        const reason = window.prompt(`Reason for blocking ${u.email}? (logged in the audit trail)`);
        if (!reason || reason.trim().length < 3) return;
        await api('admin', `/users/${u.id}/block`, { method: 'POST', body: { reason: reason.trim() } });
        setMsg({ ok: `${u.email} blocked; all sessions revoked` });
      } else {
        if (!window.confirm(`Unblock ${u.email}?`)) return;
        await api('admin', `/users/${u.id}/unblock`, { method: 'POST' });
        setMsg({ ok: `${u.email} unblocked` });
      }
      await load();
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Users</h1>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(q.trim()); }} className="flex flex-wrap gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={80} placeholder="Search email or name" className="rounded-lg border px-3 py-1.5 text-sm" />
        <select value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm">
          <option value="">All roles</option><option>PASSENGER</option><option>CAPTAIN</option><option>ADMIN</option>
        </select>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm">
          <option value="">Any status</option><option>ACTIVE</option><option>BLOCKED</option>
        </select>
        <button className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm text-white">Search</button>
      </form>
      <Msg msg={msg} />
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">User</th><th>Role</th><th>Status</th><th>Joined</th><th>Last login</th><th /></tr></thead>
          <tbody className="divide-y">
            {items.map((u) => (
              <tr key={u.id}>
                <td className="p-3"><p className="font-medium">{u.name}</p><p className="text-xs text-slate-500">{u.email}</p></td>
                <td>{u.role.toLowerCase()}</td>
                <td><StatusBadge status={u.status} />{u.blockedReason && <p className="text-xs text-slate-500">{u.blockedReason}</p>}</td>
                <td className="whitespace-nowrap">{dt(u.createdAt)}</td>
                <td className="whitespace-nowrap">{dt(u.lastLoginAt)}</td>
                <td className="pr-3 text-right">
                  {u.role !== 'ADMIN' && (
                    <button onClick={() => toggle(u)} className={`rounded-lg border px-3 py-1 text-xs ${u.status === 'ACTIVE' ? 'border-red-300 text-red-700' : ''}`}>
                      {u.status === 'ACTIVE' ? 'Block' : 'Unblock'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={items.length === 25} />
    </div>
  );
}
