import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import StatusBadge from '../../components/StatusBadge';

const FILTERS = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'];

export default function CaptainApprovals() {
  const [filter, setFilter] = useState('PENDING');
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState(null);

  const loadList = useCallback(async () => {
    const d = await api('admin', `/captains?status=${filter}&limit=50`);
    setItems(d.items);
  }, [filter]);
  useEffect(() => { loadList().catch((e) => setMsg({ err: e.message })); }, [loadList]);

  async function open(id) {
    setMsg(null);
    setReason('');
    setSelected(await api('admin', `/captains/${id}`));
  }

  async function act(action) {
    setMsg(null);
    try {
      const needsReason = action === 'reject' || action === 'suspend';
      if (needsReason && reason.trim().length < 3) return setMsg({ err: 'Please enter a reason' });
      await api('admin', `/captains/${selected.id}/${action}`, { method: 'POST', body: needsReason ? { reason } : undefined });
      setMsg({ ok: `Captain ${action}d` });
      await Promise.all([open(selected.id), loadList()]);
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  async function reviewDoc(docId, status) {
    const note = status === 'REJECTED' ? window.prompt('Reason for rejecting this document?') : undefined;
    if (status === 'REJECTED' && !note) return;
    try {
      await api('admin', `/documents/${docId}/review`, { method: 'POST', body: { status, ...(note ? { note } : {}) } });
      await open(selected.id);
    } catch (e) {
      setMsg({ err: e.message });
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-6 p-4 sm:p-8 lg:grid-cols-[1fr_1.4fr]">
      <section>
        <div className="mb-3 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={`rounded-full px-3 py-1 text-sm ${filter === f ? 'bg-brand-600 text-white' : 'bg-white shadow-sm'}`}>
              {f.toLowerCase()}
            </button>
          ))}
        </div>
        <ul className="divide-y rounded-2xl bg-white shadow-sm">
          {items.length === 0 && <li className="p-4 text-sm text-slate-500">No captains</li>}
          {items.map((c) => (
            <li key={c.id}>
              <button onClick={() => open(c.id)} className={`w-full p-4 text-left hover:bg-slate-50 ${selected?.id === c.id ? 'bg-brand-50' : ''}`}>
                <p className="font-medium">{c.name}</p>
                <p className="text-sm text-slate-500">{c.email} · {c.vehicleNumber || 'no vehicle yet'}</p>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {selected && (
        <section className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-lg font-semibold">{selected.name}</h2>
              <p className="text-sm text-slate-500">{selected.email}</p>
            </div>
            <StatusBadge status={selected.approvalStatus} />
          </div>

          {selected.vehicle ? (
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-slate-500">Vehicle</dt><dd>{selected.vehicle.vehicleNumber}</dd>
              <dt className="text-slate-500">Model</dt><dd>{selected.vehicle.model}</dd>
              <dt className="text-slate-500">Type</dt><dd>{selected.vehicle.fuelType} / {selected.vehicle.evType}</dd>
              <dt className="text-slate-500">Battery</dt><dd>{selected.vehicle.batteryKwh ?? '—'} kWh</dd>
            </dl>
          ) : <p className="text-sm text-amber-700">Vehicle not submitted</p>}

          <div className="space-y-2">
            {selected.documents.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div className="text-sm">
                  <p className="font-medium">{d.type.replace(/_/g, ' ').toLowerCase()}</p>
                  <StatusBadge status={d.status} />
                  {/* Signed, 5-minute, viewer-bound link */}
                  <a href={d.url} target="_blank" rel="noopener noreferrer" className="ml-2 text-brand-700 underline">Open</a>
                </div>
                {d.status === 'PENDING' && (
                  <div className="flex gap-2">
                    <button onClick={() => reviewDoc(d.id, 'APPROVED')} className="rounded border px-2 py-1 text-xs">Accept</button>
                    <button onClick={() => reviewDoc(d.id, 'REJECTED')} className="rounded border border-red-300 px-2 py-1 text-xs text-red-700">Reject</button>
                  </div>
                )}
              </div>
            ))}
            {selected.checklist.missingDocuments.length > 0 && (
              <p className="text-sm text-amber-700">Missing: {selected.checklist.missingDocuments.join(', ').toLowerCase()}</p>
            )}
          </div>

          <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} placeholder="Reason (required to reject or suspend)" className="w-full rounded-lg border p-2 text-sm" />
          <div className="flex flex-wrap gap-2">
            {['PENDING', 'REJECTED'].includes(selected.approvalStatus) && (
              <button onClick={() => act('approve')} disabled={!selected.checklist.readyForReview} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-40">Approve</button>
            )}
            {['PENDING', 'APPROVED'].includes(selected.approvalStatus) && (
              <button onClick={() => act('reject')} className="rounded-lg border border-red-300 px-4 py-2 text-sm text-red-700">Reject</button>
            )}
            {['PENDING', 'APPROVED'].includes(selected.approvalStatus) && (
              <button onClick={() => act('suspend')} className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-white">Suspend</button>
            )}
            {selected.approvalStatus === 'SUSPENDED' && (
              <button onClick={() => act('reinstate')} className="rounded-lg bg-brand-600 px-4 py-2 text-sm text-white">Reinstate</button>
            )}
          </div>
          {msg && <p className={`rounded-lg p-3 text-sm ${msg.err ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{msg.err || msg.ok}</p>}
        </section>
      )}
    </div>
  );
}
