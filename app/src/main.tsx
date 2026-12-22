// The website's typeface, used everywhere in the app too.
import '@fontsource-variable/quicksand/wght.css';
import '@fontsource/reenie-beanie/400';
import '@/styles/index.css';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { api, type User } from './api';
import { Shell } from './Shell';
import { Loading } from './ui';
import { Audit } from './pages/Audit';
import { ClaimFile } from './pages/ClaimFile';
import { Checklists } from './pages/Checklists';
import { Dashboard } from './pages/Dashboard';
import { Desk } from './pages/Desk';
import { Login } from './pages/Login';
import { NewClaim } from './pages/NewClaim';
import { Portal } from './pages/Portal';
import { PublicClaim } from './pages/PublicClaim';
import { Settings } from './pages/Settings';
import { SummaryPage } from './pages/SummaryPage';
import { Allocation } from './pages/Allocation';
import { Intake } from './pages/Intake';
import { Invite } from './pages/Invite';
import { Organisations } from './pages/Organisations';
import { People } from './pages/People';
import { Requests } from './pages/Requests';
import { Roles } from './pages/Roles';
import { Validation } from './pages/Validation';
import { ChangePassword } from './pages/ChangePassword';
import { Integrations } from './pages/Integrations';
import { MyWork } from './pages/MyWork';
import { Reports } from './pages/Reports';
import { CommercialPage } from './pages/CommercialPage';
import { TwoStepGate } from './Security';
import { Platform, PlatformClient } from './pages/Platform';
import { Vendors } from './pages/Vendors';
import { VendorPortal } from './pages/VendorPortal';

function Staff() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api<User>('/me').then(setUser).catch(() => setUser(null));
  }, []);
  if (user === undefined) return <div className="px-6"><Loading /></div>;
  if (!user) return <Login onSignedIn={setUser} />;
  // Someone given a temporary password chooses their own before anything else.
  if (user.mustChangePassword) return <ChangePassword user={user} onDone={() => setUser({ ...user, mustChangePassword: false })} />;
  const signOut = () => void api('/logout', { method: 'POST' }).finally(() => setUser(null));
  if (user.needsTwoStep) return <TwoStepGate onDone={() => setUser({ ...user, needsTwoStep: false, twoStep: true })} onSignOut={signOut} />;
  return (
    <Routes>
      <Route element={<Shell user={user} onSignOut={signOut} />}>
        <Route index element={<Desk />} />
        <Route path="claims/new" element={<NewClaim />} />
        <Route path="claims/:id" element={<ClaimFile />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="checklists" element={<Checklists />} />
        <Route path="team" element={<People />} />
        <Route path="people" element={<People />} />
        <Route path="roles" element={<Roles />} />
        <Route path="intake" element={<Intake />} />
        <Route path="validation" element={<Validation />} />
        <Route path="requests" element={<Requests />} />
        <Route path="allocation" element={<Allocation />} />
        <Route path="organisations" element={<Organisations />} />
        <Route path="audit" element={<Audit />} />
        <Route path="settings" element={<Settings />} />
        <Route path="my-work" element={<MyWork />} />
        <Route path="reports" element={<Reports />} />
        <Route path="commercial" element={<CommercialPage />} />
        <Route path="integrations" element={<Integrations />} />
        <Route path="platform" element={<Platform />} />
        <Route path="platform/clients/:id" element={<PlatformClient />} />
        <Route path="vendors" element={<Vendors />} />
        <Route path="*" element={<div className="py-16"><h1 className="font-display text-display-sm font-extrabold">That page is not here.</h1><Link className="text-link" to="/">Go to the desk</Link></div>} />
      </Route>
      <Route path="claims/:id/summary" element={<SummaryPage />} />
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/start" element={<PublicClaim />} />
        {/* The first address of this page. Links to it are already out there. */}
        <Route path="/claim" element={<PublicClaim />} />
        <Route path="/upload/:token" element={<Portal />} />
        <Route path="/invite/:token" element={<Invite />} />
        <Route path="/reset/:token" element={<Invite />} />
        <Route path="/vendor/*" element={<VendorPortal />} />
        <Route path="/*" element={<Staff />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
