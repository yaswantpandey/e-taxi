import { NavLink, Route, Routes } from 'react-router-dom';
import AdminDashboard from './Dashboard';
import CaptainApprovals from './CaptainApprovals';
import Users from './Users';
import Rides from './Rides';
import Payments from './Payments';
import Disputes from './Disputes';
import FareConfig from './FareConfig';
import AuditLog from './AuditLog';
import Promos from './Promos';
import SosAlerts from './SosAlerts';
import Ratings from './Ratings';
import ScheduledRides from './ScheduledRides';
import Referrals from './Referrals';
import RideChat from './RideChat';
import Analytics from './Analytics';

const LINKS = [
  ['', 'Dashboard'], ['analytics', 'Analytics'], ['sos', 'SOS alerts'], ['captains', 'Captain approvals'], ['users', 'Users'], ['rides', 'Rides'],
  ['scheduled', 'Scheduled rides'], ['chat', 'Ride chat'], ['payments', 'Payments'], ['disputes', 'Disputes'], ['ratings', 'Ratings'],
  ['fare', 'Fare config'], ['promos', 'Promos'], ['referrals', 'Referrals'], ['audit', 'Audit log'],
];
const link = ({ isActive }) => `block whitespace-nowrap rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100'}`;

export default function AdminArea() {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 p-4 lg:flex-row lg:p-6">
      <nav className="flex gap-1 overflow-x-auto lg:w-52 lg:shrink-0 lg:flex-col" aria-label="Admin">
        {LINKS.map(([to, label]) => <NavLink key={to} end={to === ''} to={`/admin${to ? `/${to}` : ''}`} className={link}>{label}</NavLink>)}
      </nav>
      <main className="min-w-0 flex-1">
        <Routes>
          <Route index element={<AdminDashboard />} />
          <Route path="captains" element={<CaptainApprovals />} />
          <Route path="users" element={<Users />} />
          <Route path="rides" element={<Rides />} />
          <Route path="payments" element={<Payments />} />
          <Route path="disputes" element={<Disputes />} />
          <Route path="fare" element={<FareConfig />} />
          <Route path="sos" element={<SosAlerts />} />
          <Route path="promos" element={<Promos />} />
          <Route path="audit" element={<AuditLog />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="scheduled" element={<ScheduledRides />} />
          <Route path="chat" element={<RideChat />} />
          <Route path="ratings" element={<Ratings />} />
          <Route path="referrals" element={<Referrals />} />
          <Route path="*" element={<AdminDashboard />} />
        </Routes>
      </main>
    </div>
  );
}
