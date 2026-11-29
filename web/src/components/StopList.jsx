import { useT } from '../i18n';

// Index of the next stop still to be reached (falls back to the server's currentStopIndex).
export const nextStopIndex = (stops = [], currentStopIndex) => {
  const i = stops.findIndex((s) => !s.reachedAt);
  if (i !== -1) return i;
  return Number.isInteger(currentStopIndex) && currentStopIndex < stops.length ? currentStopIndex : -1;
};

export const stopMarkers = (stops = [], t) => stops
  .filter((s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lng))
  .map((s, i) => ({ id: `stop${i}`, lat: s.lat, lng: s.lng, color: s.reachedAt ? '#94a3b8' : '#f59e0b', label: `${t('stop.n', { n: i + 1 })}${s.address ? ` · ${s.address}` : ''}` }));

// Pickup → intermediate stops → drop, with reached / next indicators during the trip.
export default function StopList({ pickup, drop, stops = [], currentStopIndex, showProgress = false }) {
  const t = useT();
  const next = nextStopIndex(stops, currentStopIndex);
  return (
    <div className="space-y-1">
      <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />{pickup?.address || t('ride.pickup')}</p>
      {stops.map((s, i) => (
        <p key={i} className={s.reachedAt ? 'text-slate-400' : ''}>
          <span className={`mr-2 inline-block h-2.5 w-2.5 rounded-full ${s.reachedAt ? 'bg-slate-400' : 'bg-amber-500'}`} />
          <span className="mr-1 text-xs font-medium">{t('stop.n', { n: i + 1 })}:</span>{s.address || ''}
          {showProgress && s.reachedAt && <span className="ml-1 text-xs text-emerald-700">✓ {t('stop.reached')}</span>}
          {showProgress && i === next && <span className="ml-1 rounded-full bg-amber-100 px-1.5 text-[10px] font-medium text-amber-800">{t('stop.next')}</span>}
        </p>
      ))}
      <p><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-red-600" />{drop?.address || t('ride.drop')}</p>
    </div>
  );
}
