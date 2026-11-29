import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { getSocket, emitAck } from '../lib/socket';
import { useT } from '../i18n';

const OPEN = ['ACCEPTED', 'ARRIVED', 'STARTED'];
// Socket acks carry a bare error code string.
const SEND_ERRORS = {
  TIMEOUT: 'chat.err.timeout',
  NOT_FOUND: 'chat.closed',
  RIDE_NOT_ACTIVE: 'chat.closed',
  RATE_LIMITED: 'chat.err.rate',
  INVALID_PAYLOAD: 'chat.err.length',
};

// In-ride chat between passenger and captain. Writable only while the ride is in progress.
export default function ChatPanel({ role, rideId, status }) {
  const t = useT();
  const [messages, setMessages] = useState([]);
  const [body, setBody] = useState('');
  const [err, setErr] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef(null);
  const me = role === 'captain' ? 'CAPTAIN' : 'PASSENGER';
  const enabled = OPEN.includes(status);

  useEffect(() => {
    let alive = true;
    api(role, `/rides/${rideId}/messages`).then((d) => alive && setMessages(d)).catch(() => {});
    const s = getSocket(role);
    const onMsg = (m) => {
      if (m.rideId !== rideId) return;
      setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]));
    };
    s.on('chat:message', onMsg);
    return () => { alive = false; s.off('chat:message', onMsg); };
  }, [role, rideId]);

  useEffect(() => { listRef.current?.scrollTo(0, listRef.current.scrollHeight); }, [messages]);

  async function send(e) {
    e.preventDefault();
    const text = body.trim();
    if (!text) return;
    setSending(true);
    setErr('');
    const r = await emitAck(getSocket(role), 'chat:send', { rideId, body: text });
    setSending(false);
    if (!r?.ok) return setErr(t(SEND_ERRORS[r?.error] || 'chat.err.generic'));
    setBody('');
    if (r.message) setMessages((cur) => (cur.some((x) => x.id === r.message.id) ? cur : [...cur, r.message]));
  }

  return (
    <section className="rounded-2xl bg-white p-4 shadow-sm">
      <h3 className="mb-2 font-semibold">{t(role === 'captain' ? 'chat.withPassenger' : 'chat.withCaptain')}</h3>
      <ul ref={listRef} className="max-h-56 space-y-2 overflow-y-auto text-sm">
        {messages.length === 0 && <li className="text-slate-500">{t('chat.empty')}</li>}
        {messages.map((m) => (
          <li key={m.id} className={`flex ${m.senderRole === me ? 'justify-end' : 'justify-start'}`}>
            <span className={`max-w-[80%] rounded-2xl px-3 py-2 ${m.senderRole === me ? 'bg-brand-600 text-white' : 'bg-slate-100'}`}>
              {m.body}
              <span className="ml-2 text-[10px] opacity-70">{new Date(m.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
            </span>
          </li>
        ))}
      </ul>
      {enabled ? (
        <form onSubmit={send} className="mt-3 flex gap-2">
          <input value={body} maxLength={500} onChange={(e) => setBody(e.target.value)} placeholder={t('chat.placeholder')} aria-label={t('chat.message')} className="w-full rounded-xl border px-3 py-2 text-sm" />
          <button disabled={sending || !body.trim()} className="rounded-xl bg-brand-600 px-4 text-sm font-semibold text-white disabled:opacity-40">{t('chat.send')}</button>
        </form>
      ) : (
        <p className="mt-2 text-xs text-slate-500">{t('chat.closed')}</p>
      )}
      {err && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
    </section>
  );
}
