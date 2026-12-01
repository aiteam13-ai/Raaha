import { useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { ROLE_HOME } from "@raaha/shared";
import { Protected } from "./components/Shell";
import { ToastProvider } from "./components/ui";
import Login from "./pages/Login";
import Approvals from "./pages/admin/Approvals";
import Impact from "./pages/admin/Impact";
import Live from "./pages/admin/Live";
import Pricing from "./pages/admin/Pricing";
import Rides from "./pages/admin/Rides";
import Safety from "./pages/admin/Safety";
import Driver from "./pages/Driver";
import Passenger from "./pages/Passenger";
import CommutePass from "./pages/CommutePass";
import AdminCommute from "./pages/admin/Commute";
import Account from "./pages/Account";
import Earnings from "./pages/Earnings";
import History from "./pages/History";
import Track from "./pages/Track";
import { useAuth } from "./store/auth";

function Home() {
  const { user, ready } = useAuth();
  if (!ready) return null;
  return <Navigate to={user ? ROLE_HOME[user.role] : "/login"} replace />;
}

export default function App() {
  const init = useAuth((s) => s.init);
  useEffect(() => { void init(); }, [init]);
  return (
    <ToastProvider>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login />} />
        <Route path="/track/:token" element={<Track />} />
        <Route path="/passenger" element={<Protected role="passenger"><Passenger /></Protected>} />
        <Route path="/passenger/pass" element={<Protected role="passenger"><CommutePass /></Protected>} />
        <Route path="/passenger/history" element={<Protected role="passenger"><History role="passenger" /></Protected>} />
        <Route path="/passenger/account" element={<Protected role="passenger"><Account /></Protected>} />
        <Route path="/driver/history" element={<Protected role="driver"><History role="driver" /></Protected>} />
        <Route path="/driver/earnings" element={<Protected role="driver"><Earnings /></Protected>} />
        <Route path="/driver" element={<Protected role="driver"><Driver /></Protected>} />
        <Route path="/admin" element={<Protected role="admin"><Live /></Protected>} />
        <Route path="/admin/approvals" element={<Protected role="admin"><Approvals /></Protected>} />
        <Route path="/admin/impact" element={<Protected role="admin"><Impact /></Protected>} />
        <Route path="/admin/pricing" element={<Protected role="admin"><Pricing /></Protected>} />
        <Route path="/admin/safety" element={<Protected role="admin"><Safety /></Protected>} />
        <Route path="/admin/commute" element={<Protected role="admin"><AdminCommute /></Protected>} />
        <Route path="/admin/rides" element={<Protected role="admin"><Rides /></Protected>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ToastProvider>
  );
}
