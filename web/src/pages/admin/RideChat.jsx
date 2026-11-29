import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { dt, Msg, titleCase } from '../../lib/format';

// Reading private ride chat is privileged: every view requires a reason and is audited server-side.
export default function RideChat() {
  const [params, setParams] = useSearchParams();
  const [rideId, setRideId] = useState(params.get('ride') || '');
  const [reason, setReason] = useState('');
  const [messages, setMessages] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function view(e) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setMessages(null);
    try {
      const id = rideId.trim();
      const d = await api('admin', `/rides/${encodeURIComponent(id)}/messages/view`, { method: 'POST', body: { reason: reason.trim() } });
      setMessages(d.messages || []);
      setParams({ ride: id }, { replace: true });
    } catch (e2) {
      setMsg({ err: e2.message });
    } finally {
      setBusy(false);
    }
  }

  const input = 'w-full rounded-lg border px-3 py-2';
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Ride chat</h1>
      <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Access to ride chat is audited. Your admin account, the ride and the reason you give are recorded on every view.</p>
      <form onSubmit={view} className="grid gap-3 rounded-2xl bg-white p-4 text-sm shadow-sm sm:grid-cols-2">
        <label>Ride ID<input required value={rideId} onChange={(e) => setRideId(e.target.value)} className={`${input} font-mono`} /></label>
        <label>Reason<input required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. dispute #123 investigation" className={input} /></label>
        <div className="sm:col-span-2">
          <button disabled={busy || !rideId.trim() || reason.trim().length < 3} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">View messages</button>
        </div>
      </form>
      <Msg msg={msg} />
      {messages && (
        <section className="space-y-2 rounded-2xl bg-white p-4 text-sm shadow-sm">
          {messages.length === 0 && <p className="text-slate-500">No messages on this ride</p>}
          {messages.map((m) => (
            <div key={m.id} className={`flex ${m.senderRole === 'CAPTAIN' ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[75%] rounded-2xl px-3 py-2 ${m.senderRole === 'CAPTAIN' ? 'bg-brand-50' : 'bg-slate-100'}`}>
                <p className="text-xs text-slate-500">{m.senderName} ({titleCase(m.senderRole)}) - {dt(m.createdAt)}</p>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
