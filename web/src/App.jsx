import { Navigate, Route, Routes } from 'react-router-dom';
import RoleLogin from './pages/RoleLogin';
import AdminLogin from './pages/AdminLogin';
import RoleHome from './pages/RoleHome';
import RequireRole from './components/RequireRole';
import CaptainArea from './pages/captain/CaptainArea';
import AdminArea from './pages/admin/AdminArea';
import PassengerHome from './pages/passenger/PassengerHome';
import SharedTrip from './pages/SharedTrip';

const area = (role, page) => (
  <RequireRole role={role}>
    <RoleHome role={role}>{page}</RoleHome>
  </RequireRole>
);

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/passenger/login" replace />} />

      <Route path="/passenger/login" element={<RoleLogin role="passenger" />} />
      <Route path="/passenger/*" element={area('passenger', <PassengerHome />)} />

      <Route path="/captain/login" element={<RoleLogin role="captain" />} />
      <Route path="/captain/*" element={area('captain', <CaptainArea />)} />

      <Route path="/admin/login" element={<AdminLogin />} />
      <Route path="/admin/*" element={area('admin', <AdminArea />)} />

      <Route path="/share/:token" element={<SharedTrip />} />

      <Route path="*" element={<div className="p-8 text-center">Page not found</div>} />
    </Routes>
  );
}
