import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { rupees } from '../../lib/geo';
import { payWithRazorpay, newIdempotencyKey } from '../../lib/razorpay';
import { useT } from '../../i18n';

const QUICK = [10000, 20000, 50000, 100000]; // ₹100, ₹200, ₹500, ₹1000

export default function Wallet() {
  const t = useT();
  const [w, setW] = useState(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = useCallback(() => api('passenger', '/wallet').then(setW), []);
  useEffect(() => { load().catch((e) => setMsg({ err: e.message })); }, [load]);

  async function payDues() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api('passenger', '/wallet/dues/pay', { method: 'POST' });
      setMsg({ ok: t('wallet.duesCleared', { amount: rupees(r.paidPaise) }) });
      await load();
    } catch (e) {
      setMsg({ err: e.message });
    } finally {
      setBusy(false);
    }
  }

  async function topup(paise) {
    setBusy(true);
    setMsg(null);
    try {
      const key = newIdempotencyKey();
      const order = await api('passenger', '/wallet/topups', { method: 'POST', body: { amountPaise: paise }, headers: { 'Idempotency-Key': key } });
      await payWithRazorpay(order, { description: 'Wallet top-up' });
      setMsg({ ok: t('wallet.added', { amount: rupees(paise) }) });
      setAmount('');
      await load();
    } catch (e) {
      setMsg({ err: e.message });
    } finally {
      setBusy(false);
    }
  }

  if (!w) return <p className="p-8 text-center text-slate-500">{msg?.err || t('wallet.loading')}</p>;
  const custom = Math.round(Number(amount) * 100);
  const customValid = Number.isFinite(custom) && custom >= 1000 && custom <= 1000000;

  return (
    <div className="mx-auto max-w-xl space-y-5 p-4 sm:p-8">
      <section className="rounded-2xl bg-gradient-to-br from-brand-600 to-brand-700 p-6 text-white shadow">
        <p className="text-sm opacity-90">{t('wallet.balance')}</p>
        <p className="mt-1 text-4xl font-bold">{rupees(w.balancePaise)}</p>
        {w.duesPaise > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded bg-white/15 px-3 py-2 text-sm">
            <span>{t('wallet.dues', { amount: rupees(w.duesPaise) })}</span>
            <button disabled={busy || w.balancePaise < w.duesPaise} onClick={payDues} className="rounded bg-white px-3 py-1 font-medium text-brand-700 disabled:opacity-50">{t('pay.fromWallet')}</button>
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
        <h2 className="font-semibold">{t('wallet.addMoney')}</h2>
        <div className="grid grid-cols-4 gap-2">
          {QUICK.map((p) => (
            <button key={p} disabled={busy || w.balancePaise + p > w.maxBalancePaise} onClick={() => topup(p)} className="rounded-lg border py-2 text-sm hover:bg-brand-50 disabled:opacity-40">+{rupees(p)}</button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); if (customValid) topup(custom); }} className="flex gap-2">
          <input type="number" min="10" max="10000" step="1" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={t('wallet.other')} className="w-full rounded-lg border px-3 py-2" />
          <button disabled={busy || !customValid} className="rounded-lg bg-brand-600 px-4 font-medium text-white disabled:opacity-40">{t('common.add')}</button>
        </form>
        <p className="text-xs text-slate-500">{t('wallet.max', { amount: rupees(w.maxBalancePaise) })}</p>
        {msg && <p role="status" className={`rounded-lg p-3 text-sm ${msg.err ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{msg.err || msg.ok}</p>}
      </section>

      <Referral onApplied={load} />

      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <h2 className="mb-2 font-semibold">{t('wallet.transactions')}</h2>
        {w.transactions.length === 0 && <p className="text-sm text-slate-500">{t('wallet.noTx')}</p>}
        <ul className="divide-y">
          {w.transactions.map((tx) => {
            const key = `wallet.reason.${tx.reason}`;
            const reason = t(key);
            return (
              <li key={tx.id} className="flex items-center justify-between py-3 text-sm">
                <div>
                  <p className="font-medium">{reason === key ? tx.reason : reason}</p>
                  <p className="text-xs text-slate-500">{new Date(tx.createdAt).toLocaleString('en-IN')}</p>
                </div>
                <div className="text-right">
                  <p className={tx.direction === 'CREDIT' ? 'font-semibold text-emerald-700' : 'font-semibold'}>{tx.direction === 'CREDIT' ? '+' : '−'}{rupees(tx.amountPaise)}</p>
                  <p className="text-xs text-slate-500">{t('wallet.bal')} {rupees(tx.balanceAfterPaise)}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function Referral({ onApplied }) {
  const t = useT();
  const [r, setR] = useState(null);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('passenger', '/referral').then(setR).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(r.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* code is visible for manual copy */ }
  }

  async function apply(e) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('passenger', '/referral/apply', { method: 'POST', body: { code: code.trim().toUpperCase() } });
      setMsg({ ok: t('ref.applied') });
      setCode('');
      await Promise.all([load(), onApplied?.()]);
    } catch (e2) {
      setMsg({ err: e2.message });
    } finally {
      setBusy(false);
    }
  }

  if (!r) return null;
  return (
    <section className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
      <h2 className="font-semibold">{t('ref.title')}</h2>
      <p className="text-sm text-slate-600">{t('ref.share', { amount: rupees(r.rewardPaise) })}</p>
      <div className="flex items-center gap-2">
        <p className="flex-1 rounded-lg border border-dashed bg-slate-50 px-3 py-2 text-center font-mono text-lg tracking-widest">{r.code}</p>
        <button onClick={copy} className="rounded-lg border px-4 py-2 text-sm">{copied ? t('common.copied') : t('common.copy')}</button>
      </div>
      <p className="text-sm text-slate-600">{t(r.referredCount === 1 ? 'ref.stats.one' : 'ref.stats.other', { n: r.referredCount, amount: rupees(r.earnedPaise) })}</p>
      <form onSubmit={apply} className="flex gap-2">
        <input value={code} maxLength={8} onChange={(e) => setCode(e.target.value)} placeholder={t('ref.haveCode')} aria-label={t('ref.code')} className="w-full rounded-lg border px-3 py-2 uppercase" />
        <button disabled={busy || !code.trim()} className="rounded-lg bg-brand-600 px-4 font-medium text-white disabled:opacity-40">{t('common.apply')}</button>
      </form>
      {msg && <p role="status" className={`rounded-lg p-3 text-sm ${msg.err ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{msg.err || msg.ok}</p>}
    </section>
  );
}
