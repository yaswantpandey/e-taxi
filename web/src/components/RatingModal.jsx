import { useState } from 'react';
import { api } from '../lib/api';
import { useT } from '../i18n';
import Modal from './Modal';
import TipPanel from './TipPanel';

// Post-trip rating of the other party. onDone(stars|null) — null when skipped.
// Passengers can also tip from here (tipPaise / onTipped come from the ride).
export default function RatingModal({ role, rideId, onDone, tipPaise, onTipped }) {
  const t = useT();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api(role, `/rides/${rideId}/rating`, { method: 'POST', body: { stars, ...(comment.trim() ? { comment: comment.trim() } : {}) } });
      onDone(stars);
    } catch (e2) {
      if (e2.code === 'ALREADY_RATED') return onDone(stars);
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t(role === 'captain' ? 'rate.passenger' : 'rate.captain')} onClose={() => onDone(null)}>
      <form onSubmit={submit} className="space-y-3">
        <div className="flex justify-center gap-1" role="radiogroup" aria-label={t('rate.stars')}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={t(n > 1 ? 'rate.nStars' : 'rate.oneStar', { n })} onClick={() => setStars(n)}
              className={`text-4xl ${n <= stars ? 'text-amber-400' : 'text-slate-300'}`}>
              ★
            </button>
          ))}
        </div>
        <textarea value={comment} maxLength={300} rows={3} onChange={(e) => setComment(e.target.value)} placeholder={t('rate.comment')} className="w-full rounded-lg border p-2 text-sm" />
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        <button disabled={busy || !stars} className="w-full rounded-xl bg-brand-600 py-3 font-semibold text-white disabled:opacity-40">{t('rate.submit')}</button>
      </form>
      {role === 'passenger' && (
        <div className="mt-4 border-t pt-4">
          <TipPanel compact rideId={rideId} tipPaise={tipPaise} onTipped={onTipped} />
        </div>
      )}
    </Modal>
  );
}
