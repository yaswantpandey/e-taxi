export const dt = (v) => (v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const titleCase = (s) => (s ? s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '');

export function Pager({ page, setPage, hasMore }) {
  return (
    <div className="mt-3 flex items-center justify-end gap-2 text-sm">
      <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded border px-3 py-1 disabled:opacity-40">Prev</button>
      <span className="text-slate-500">Page {page}</span>
      <button disabled={!hasMore} onClick={() => setPage(page + 1)} className="rounded border px-3 py-1 disabled:opacity-40">Next</button>
    </div>
  );
}

export function Msg({ msg }) {
  if (!msg) return null;
  return <p role="status" className={`rounded-lg p-3 text-sm ${msg.err ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{msg.err || msg.ok}</p>;
}
