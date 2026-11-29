import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

// Debounced address search through our backend (never straight to Nominatim).
export default function PlaceSearch({ label, value, onSelect, near, accent, role = 'passenger' }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const seq = useRef(0);

  useEffect(() => setQ(value?.address || ''), [value]);

  useEffect(() => {
    const term = q.trim();
    if (!open || term.length < 3 || term === value?.address) return setItems([]);
    const id = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: term });
        if (near) params.set('lat', near.lat.toFixed(3)), params.set('lng', near.lng.toFixed(3));
        const d = await api(role, `/places/search?${params}`);
        if (id === seq.current) setItems(d.items), setErr('');
      } catch (e) {
        if (id === seq.current) setErr(e.message);
      }
    }, 450);
    return () => clearTimeout(t);
  }, [q, open, near, value, role]);

  return (
    <div className="relative">
      <label className="flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 focus-within:border-brand-500">
        <span className={`h-3 w-3 shrink-0 rounded-full ${accent}`} aria-hidden />
        <span className="sr-only">{label}</span>
        <input
          value={q}
          maxLength={120}
          placeholder={label}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => setQ(e.target.value)}
          className="w-full bg-transparent text-sm outline-none"
        />
      </label>
      {open && (items.length > 0 || err) && (
        <ul className="absolute z-[1000] mt-1 max-h-64 w-full overflow-auto rounded-xl border bg-white shadow-lg">
          {err && <li className="p-3 text-sm text-red-700">{err}</li>}
          {items.map((p) => (
            <li key={`${p.lat},${p.lng}`}>
              <button
                type="button"
                onMouseDown={() => { onSelect({ lat: p.lat, lng: p.lng, address: p.label }); setItems([]); }}
                className="w-full p-3 text-left text-sm hover:bg-slate-50"
              >
                {p.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
