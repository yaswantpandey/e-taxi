import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import Modal from '../../components/Modal';

// Open SOS alerts; poll so new emergencies show up without a reload.
export default function SosAlerts() {
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const [resolving, setResolving] = useState(null);

  const load = useCallback(() => api('admin', '/sos?status=OPEN').then(setItems).catch((e) => setErr(e.message)), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  if (!items) return <p className="p-8 text-slate-500">{err || 'Loading…'}</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Open SOS alerts</h1>
      {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
      {items.length === 0 && <p className="text-sm text-slate-500">No open alerts</p>}
      <div className="space-y-3">
        {items.map((a) => (
          <section key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-l-4 border-red-600 bg-white p-4 text-sm shadow-sm">
            <div>
              <p className="font-semibold">{a.user?.name} <span className="font-normal text-slate-500">({a.user?.role?.toLowerCase()}) · {a.user?.email}</span></p>
              <p className="text-slate-600">Ride <span className="font-mono">{a.rideId}</span>{a.rideStatus ? ` (${a.rideStatus.toLowerCase()})` : ''} · {new Date(a.createdAt).toLocaleString('en-IN')}</p>
              {a.lat != null && a.lng != null ? (
                <a href={`https://www.openstreetmap.org/?mlat=${a.lat}&mlon=${a.lng}#map=17/${a.lat}/${a.lng}`} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline">
                  View location ({Number(a.lat).toFixed(5)}, {Number(a.lng).toFixed(5)})
                </a>
              ) : <p className="text-slate-500">No location shared</p>}
            </div>
            <button onClick={() => setResolving(a)} className="rounded-xl bg-brand-600 px-4 py-2 font-medium text-white">Resolve</button>
          </section>
        ))}
      </div>
      {resolving && <ResolveModal alert={resolving} onClose={() => setResolving(null)} onDone={() => { setResolving(null); load(); }} />}
    </div>
  );
}

function ResolveModal({ alert, onClose, onDone }) {
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('admin', `/sos/${alert.id}/resolve`, { method: 'POST', body: note.trim() ? { note: note.trim() } : {} });
      onDone();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Resolve SOS" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <p>{alert.user?.name} · ride <span className="font-mono">{alert.rideId}</span></p>
        <textarea value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} placeholder="Resolution note (optional, audited)" className="w-full rounded-lg border p-2" />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        <button disabled={busy} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">Mark resolved</button>
      </form>
    </Modal>
  );
}
