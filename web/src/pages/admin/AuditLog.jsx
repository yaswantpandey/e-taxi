import { Fragment, useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dt, Pager, Msg, titleCase } from '../../lib/format';

const ACTIONS = ['', 'CAPTAIN_APPROVE', 'CAPTAIN_REJECT', 'CAPTAIN_SUSPEND', 'CAPTAIN_REINSTATE', 'DOCUMENT_APPROVED', 'DOCUMENT_REJECTED',
  'USER_BLOCK', 'USER_UNBLOCK', 'RIDE_CANCEL', 'PAYMENT_REFUND', 'DISPUTE_RESOLVE', 'DISPUTE_REJECT', 'FARE_CONFIG_UPDATE', 'ADMIN_CREATE'];

// Read-only view of the append-only audit trail (DB triggers block UPDATE/DELETE).
export default function AuditLog() {
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page), limit: '50' });
    if (action) p.set('action', action);
    setItems((await api('admin', `/audit-logs?${p}`)).items);
  }, [action, page]);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Audit log</h1>
      <select value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} className="rounded-lg border px-2 py-1.5 text-sm">
        {ACTIONS.map((a) => <option key={a} value={a}>{a ? titleCase(a) : 'All actions'}</option>)}
      </select>
      <Msg msg={msg} />
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">When</th><th>Admin</th><th>Action</th><th>Target</th><th>IP</th></tr></thead>
          <tbody className="divide-y">
            {items.map((a) => (
              <Fragment key={a.id}>
                <tr onClick={() => setOpen(open === a.id ? null : a.id)} className="cursor-pointer hover:bg-slate-50">
                  <td className="whitespace-nowrap p-3">{dt(a.at)}</td>
                  <td>{a.adminEmail}</td>
                  <td className="font-medium">{titleCase(a.action)}</td>
                  <td className="font-mono text-xs">{a.targetType}{a.targetId ? `:${a.targetId}` : ''}</td>
                  <td className="text-xs text-slate-500">{a.ip || '—'}</td>
                </tr>
                {open === a.id && (
                  <tr>
                    <td colSpan={5} className="bg-slate-50 p-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div><p className="text-xs font-medium uppercase text-slate-500">Before</p><pre className="overflow-x-auto whitespace-pre-wrap text-xs">{JSON.stringify(a.before, null, 2)}</pre></div>
                        <div><p className="text-xs font-medium uppercase text-slate-500">After</p><pre className="overflow-x-auto whitespace-pre-wrap text-xs">{JSON.stringify(a.after, null, 2)}</pre></div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} setPage={setPage} hasMore={items.length === 50} />
    </div>
  );
}
