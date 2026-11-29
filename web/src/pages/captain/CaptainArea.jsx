import { useEffect, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { api } from '../../lib/api';
import { useT } from '../../i18n';
import CaptainOnboarding from './Onboarding';
import { CaptainDashboard } from './CaptainHome';
import Earnings from './Earnings';
import RideHistory from '../shared/RideHistory';
import Receipt from '../shared/Receipt';

const tab = ({ isActive }) => `px-3 py-2 text-sm ${isActive ? 'border-b-2 border-brand-600 font-medium text-brand-700' : 'text-slate-600'}`;

// Unapproved captains only ever see onboarding; approved captains get Drive / Earnings / Trips / Documents.
export default function CaptainArea() {
  const t = useT();
  const [ob, setOb] = useState(null);
  useEffect(() => { api('captain', '/onboarding').then(setOb).catch(() => setOb(false)); }, []);
  if (ob === null) return <p className="p-8 text-center text-slate-500">{t('common.loading')}</p>;
  if (!ob || ob.approvalStatus !== 'APPROVED') return <CaptainOnboarding />;
  return (
    <>
      <nav className="flex gap-2 overflow-x-auto border-b bg-white px-4 print:hidden">
        <NavLink end to="/captain" className={tab}>{t('nav.drive')}</NavLink>
        <NavLink to="/captain/earnings" className={tab}>{t('nav.earnings')}</NavLink>
        <NavLink to="/captain/trips" className={tab}>{t('nav.trips')}</NavLink>
        <NavLink to="/captain/documents" className={tab}>{t('nav.documents')}</NavLink>
      </nav>
      <Routes>
        <Route index element={<CaptainDashboard initialOnline={ob.isOnline} />} />
        <Route path="earnings" element={<Earnings />} />
        <Route path="trips" element={<RideHistory role="captain" />} />
        <Route path="documents" element={<CaptainOnboarding />} />
        <Route path="receipt/:id" element={<Receipt role="captain" />} />
        <Route path="*" element={<CaptainDashboard initialOnline={ob.isOnline} />} />
      </Routes>
    </>
  );
}
