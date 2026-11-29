import { useEffect, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { api } from '../../lib/api';
import { useT } from '../../i18n';
import BookRide from './BookRide';
import RideTracker from './RideTracker';
import Wallet from './Wallet';
import Upcoming from './Upcoming';
import RideHistory from '../shared/RideHistory';
import Receipt from '../shared/Receipt';

function RideFlow() {
  const t = useT();
  const [rideId, setRideId] = useState(undefined);
  useEffect(() => {
    api('passenger', '/rides/active').then((d) => setRideId(d.ride?.id || null)).catch(() => setRideId(null));
  }, []);
  if (rideId === undefined) return <p className="p-8 text-center text-slate-500">{t('common.loading')}</p>;
  if (rideId) return <RideTracker rideId={rideId} onDone={() => setRideId(null)} />;
  return <BookRide onBooked={(ride) => setRideId(ride.id)} />;
}

const tab = ({ isActive }) => `px-3 py-2 text-sm ${isActive ? 'border-b-2 border-brand-600 font-medium text-brand-700' : 'text-slate-600'}`;

// Passenger area: ride flow (shows the active ride after reloads) and wallet.
export default function PassengerHome() {
  const t = useT();
  return (
    <>
      <nav className="flex gap-2 overflow-x-auto border-b bg-white px-4 print:hidden">
        <NavLink end to="/passenger" className={tab}>{t('nav.ride')}</NavLink>
        <NavLink to="/passenger/upcoming" className={tab}>{t('nav.upcoming')}</NavLink>
        <NavLink to="/passenger/trips" className={tab}>{t('nav.trips')}</NavLink>
        <NavLink to="/passenger/wallet" className={tab}>{t('nav.wallet')}</NavLink>
      </nav>
      <Routes>
        <Route index element={<RideFlow />} />
        <Route path="upcoming" element={<Upcoming />} />
        <Route path="trips" element={<RideHistory role="passenger" />} />
        <Route path="wallet" element={<Wallet />} />
        <Route path="receipt/:id" element={<Receipt role="passenger" />} />
        <Route path="*" element={<RideFlow />} />
      </Routes>
    </>
  );
}
