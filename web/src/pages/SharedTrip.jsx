import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import RideMap from '../components/RideMap';

const LABEL = {
  SEARCHING: 'Finding an e-taxi',
  ACCEPTED: 'Captain is on the way to pickup',
  ARRIVED: 'Captain has arrived at pickup',
  STARTED: 'On trip',
  COMPLETED: 'Trip completed',
  CANCELLED: 'Ride cancelled',
  NO_CAPTAIN: 'No e-taxi was available',
};
const TERMINAL = ['COMPLETED', 'CANCELLED', 'NO_CAPTAIN'];

// Public, no-auth live view of a trip shared by a passenger. Polls until the ride ends.
export default function SharedTrip() {
  const { token } = useParams();
  const [d, setD] = useState(null);
  const [gone, setGone] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    let timer;
    const load = async () => {
      try {
        const res = await fetch(`/api/public/share/${encodeURIComponent(token)}`, { credentials: 'omit' });
        const json = await res.json().catch(() => ({}));
        if (!alive) return;
        if (res.status === 404 || json.error?.code === 'SHARE_NOT_FOUND') return setGone(true);
        if (!res.ok || json.success === false) throw new Error(json.error?.message || 'Could not load trip');
        setD(json.data);
        setErr('');
        if (TERMINAL.includes(json.data.status)) return;
      } catch (e) {
        if (alive) setErr(e.message);
      }
      if (alive) timer = setTimeout(load, 5000);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [token]);

  if (gone) {
    return (
      <div className="mx-auto max-w-md p-8 text-center">
        <h1 className="text-xl font-semibold">This trip link has expired</h1>
        <p className="mt-2 text-sm text-slate-600">The rider stopped sharing or the trip has ended. Ask them for a new link if you still need it.</p>
      </div>
    );
  }
  if (!d) return <p className="p-8 text-center text-slate-500">{err || 'Loading trip…'}</p>;

  const loc = d.location;
  const markers = loc && !TERMINAL.includes(d.status) ? [{ id: 'cap', lat: loc.lat, lng: loc.lng, color: '#0f172a', label: 'E-taxi' }] : [];
  return (
    <div className="flex h-screen flex-col lg:flex-row">
      <aside className="order-2 space-y-4 overflow-y-auto bg-slate-50 p-4 lg:order-1 lg:w-[400px]">
        <section className="rounded-2xl bg-white p-4 shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-500">Shared trip · status</p>
          <h1 className="text-lg font-semibold">{LABEL[d.status] || d.status}</h1>
          {d.updatedAt && <p className="text-xs text-slate-500">Updated {new Date(d.updatedAt).toLocaleTimeString('en-IN')}</p>}
        </section>
        {(d.captainFirstName || d.vehicle) && (
          <section className="rounded-2xl bg-white p-4 text-sm shadow-sm">
            {d.captainFirstName && <p className="font-medium">Captain {d.captainFirstName}</p>}
            {d.vehicle && <p className="text-slate-600">{[d.vehicle.color, d.vehicle.model].filter(Boolean).join(' ')} · <span className="font-mono">{d.vehicle.plate}</span></p>}
          </section>
        )}
        <section className="space-y-1 rounded-2xl bg-white p-4 text-sm shadow-sm">
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />{d.pickup?.address || 'Pickup'}</p>
          <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-red-600" />{d.drop?.address || 'Drop'}</p>
        </section>
        {loc?.at && !TERMINAL.includes(d.status) && <p className="text-xs text-slate-500">Location as of {new Date(loc.at).toLocaleTimeString('en-IN')}</p>}
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
      </aside>
      <div className="order-1 h-[45vh] lg:order-2 lg:h-auto lg:flex-1">
        <RideMap center={loc || d.pickup || { lat: 19.076, lng: 72.8777 }} pickup={d.pickup} drop={d.drop} extraMarkers={markers} />
      </div>
    </div>
  );
}
