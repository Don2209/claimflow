import { useEffect, useState, type ReactNode } from 'react';
import { BarChart3, Building2, CheckSquare, Gauge, Handshake, LifeBuoy, FolderOpen, History, Inbox, LayoutGrid, LineChart, ListChecks, LogOut, Mail, Menu, Plug, Scale, Settings, ShieldCheck, Users, X } from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { LogoMark } from '@/components/Logo';
import { cn } from '@/lib/cn';
import { api, can, type Meta, type User } from './api';
import { Bell } from './Bell';
import { Notice } from './ui';

/** The menu name for outside vendors, in the industry's words. */
const VENDOR_WORDS: Record<string, string> = { legal: 'Outside firms and experts', customs: 'Partners', property: 'Contractors', hiring: 'Screening partners' };
const vendorWord = (industry?: string) => (industry && VENDOR_WORDS[industry]) || 'Service providers';

/** While the platform administrator is inside a client's account, this stays on every page. */
function SupportBanner({ user, organisation }: { user: User; organisation: string }) {
  const [busy, setBusy] = useState(false);
  const leave = () => {
    setBusy(true);
    void api('/support/leave', { method: 'POST' }).finally(() => window.location.assign('/platform'));
  };
  if (!user.support) return null;
  return (
    <div className="ink mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md bg-canvas px-4 py-3 text-fg" role="status">
      <p className="flex items-start gap-2 text-small">
        <LifeBuoy className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>You are in <strong>{organisation}</strong> as ClaimsFlow support, {user.support.level === 'full' ? 'able to look and act' : 'looking only'}, until {new Date(user.support.expiresAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. Everything you do is in their audit trail.</span>
      </p>
      <button type="button" onClick={leave} disabled={busy} className="min-h-9 rounded-full bg-fg px-4 text-small font-semibold text-canvas hover:opacity-90">Leave</button>
    </div>
  );
}

export type ShellContext = { user: User; meta: Meta; reloadMeta: () => void };

function Item({ to, icon, children, onClick, count }: { to: string; icon: ReactNode; children: ReactNode; onClick?: () => void; count?: number }) {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      onClick={onClick}
      className={({ isActive }) =>
        cn('flex min-h-11 items-center gap-3 rounded-md px-3 text-small font-semibold transition-colors', isActive ? 'bg-primary text-on-primary' : 'text-fg hover:bg-fg hover:text-canvas')
      }
    >
      {icon}
      <span className="flex-1">{children}</span>
      {count ? <span className="tabular rounded-full border border-current px-1.5 text-caption">{count}</span> : null}
    </NavLink>
  );
}

export function Shell({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [open, setOpen] = useState(false);
  const reloadMeta = () => void api<Meta>('/meta').then(setMeta).catch(() => undefined);
  useEffect(() => {
    reloadMeta();
    // Keeps the queue counts beside the menu current.
    const timer = setInterval(reloadMeta, 30_000);
    return () => clearInterval(timer);
  }, []);
  const [available, setAvailable] = useState(user.available);
  const toggleAway = () => void api('/me/available', { method: 'PUT', body: { available: !available } }).then(() => setAvailable(!available));
  const close = () => setOpen(false);
  const icon = 'size-[1.15rem] shrink-0';
  const brand = meta?.organisation.logo
    ? <span className="inline-flex min-w-0 items-center gap-2"><img src={meta.organisation.logo} alt="" className="h-8 max-w-[7rem] object-contain" /><span className="truncate text-[1.05rem] font-bold">{meta.organisation.name}</span></span>
    : <span className="inline-flex items-center gap-2 font-display text-[1.5rem] font-extrabold"><LogoMark /> ClaimsFlow</span>;
  const bell = <Bell unread={meta?.counts.unread ?? 0} onChange={reloadMeta} />;
  const workCount = (meta?.counts.myTasks ?? 0) + (meta?.counts.approvals ?? 0) + (meta?.counts.offerApprovals ?? 0);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_1fr]">
      <header className="ink sticky top-0 z-30 flex items-center justify-between bg-canvas px-4 py-2.5 text-fg lg:hidden">
        {brand}
        <span className="flex items-center gap-1">{bell}</span>
        <button type="button" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)} className="grid size-11 place-items-center rounded-md hover:bg-fg hover:text-canvas">
          {open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </button>
      </header>
      <aside className={cn('ink z-20 flex-col bg-canvas p-3 text-fg lg:sticky lg:top-0 lg:flex lg:h-dvh', open ? 'flex' : 'hidden')}>
        <div className="mb-5 mt-1 hidden items-center justify-between gap-2 px-2 lg:flex">{brand}{bell}</div>
        <nav aria-label="Main" className="-mx-1 grid min-h-0 gap-1 overflow-y-auto px-1">
          <Item to="/" onClick={close} icon={<FolderOpen className={icon} aria-hidden="true" />}>{meta?.industry.words.desk ?? 'Desk'}</Item>
          <Item to="/my-work" onClick={close} count={workCount} icon={<CheckSquare className={icon} aria-hidden="true" />}>My work</Item>
          {can(user, 'intake.triage') && <Item to="/intake" onClick={close} count={meta?.counts.waitingToSort} icon={<Inbox className={icon} aria-hidden="true" />}>Intake</Item>}
          <Item to="/validation" onClick={close} icon={<ListChecks className={icon} aria-hidden="true" />}>Waiting on documents</Item>
          {can(user, 'requests.send', 'requests.approve') && <Item to="/requests" onClick={close} count={meta?.counts.draftsToApprove} icon={<Mail className={icon} aria-hidden="true" />}>Requests</Item>}
          {can(user, 'allocation.view') && <Item to="/allocation" onClick={close} icon={<LayoutGrid className={icon} aria-hidden="true" />}>Allocation</Item>}
          {can(user, 'reports.view') && <Item to="/dashboard" onClick={close} icon={<BarChart3 className={icon} aria-hidden="true" />}>Where files are stuck</Item>}
          {can(user, 'reports.view') && <Item to="/reports" onClick={close} icon={<LineChart className={icon} aria-hidden="true" />}>Reports</Item>}
          {!user.hiddenFields.includes('money') && can(user, 'reports.view', 'pricing.manage', 'walls.manage') && <Item to="/commercial" onClick={close} icon={<Scale className={icon} aria-hidden="true" />}>{meta?.commercial.desk ?? 'Offers'}</Item>}
          <Item to="/checklists" onClick={close} icon={<ListChecks className={icon} aria-hidden="true" />}>Checklists</Item>
          {can(user, 'users.manage', 'teams.manage') && <Item to="/people" onClick={close} icon={<Users className={icon} aria-hidden="true" />}>People and teams</Item>}
          {can(user, 'roles.manage') && <Item to="/roles" onClick={close} icon={<ShieldCheck className={icon} aria-hidden="true" />}>User types</Item>}
          {can(user, 'audit.view') && <Item to="/audit" onClick={close} icon={<History className={icon} aria-hidden="true" />}>Audit trail</Item>}
          {can(user, 'integrations.manage') && <Item to="/integrations" onClick={close} icon={<Plug className={icon} aria-hidden="true" />}>Integrations</Item>}
          {can(user, 'vendors.manage', 'jobs.assign') && <Item to="/vendors" onClick={close} icon={<Handshake className={icon} aria-hidden="true" />}>{vendorWord(meta?.industry.id)}</Item>}
          {user.platformAdmin && !user.support && <Item to="/platform" onClick={close} icon={<Gauge className={icon} aria-hidden="true" />}>Platform</Item>}
          {user.platformAdmin && !user.support && <Item to="/organisations" onClick={close} icon={<Building2 className={icon} aria-hidden="true" />}>Organisations</Item>}
          <Item to="/settings" onClick={close} icon={<Settings className={icon} aria-hidden="true" />}>Settings</Item>
        </nav>
        <div className="mt-6 border-t border-line pt-3 lg:mt-auto">
          {user.organisation && <p className="truncate px-3 text-caption uppercase tracking-wide text-muted">{user.organisation.name}</p>}
          <p className="truncate px-3 text-small font-semibold">{user.name}</p>
          <p className="truncate px-3 text-caption text-muted">{user.role || 'No user type'}</p>
          {can(user, 'files.receive') && (
            <button type="button" onClick={toggleAway} aria-pressed={!available} className="mt-2 flex min-h-9 w-full items-center gap-3 rounded-md px-3 text-caption hover:bg-fg hover:text-canvas">
              <span className={cn('size-2.5 rounded-full border border-current', available && 'bg-current')} aria-hidden="true" />
              {available ? 'Available for new files' : 'Away: no new files'}
            </button>
          )}
          <button type="button" onClick={onSignOut} className="mt-1 flex min-h-10 w-full items-center gap-3 rounded-md px-3 text-small hover:bg-fg hover:text-canvas">
            <LogOut className={icon} aria-hidden="true" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 bg-sunken/60 px-4 py-6 sm:px-6 lg:px-9 lg:py-8">
        <div className="mx-auto max-w-[84rem]">
          {user.support && <SupportBanner user={user} organisation={meta?.organisation.name ?? user.organisation?.name ?? 'this organisation'} />}
          {meta && !meta.ai && (
            <div className="mb-5">
              <Notice>
                <strong>The AI is not connected yet.</strong> Documents are stored safely and will wait in the queue, but nothing is read until a manager adds the key on the server.
              </Notice>
            </div>
          )}
          {meta && <Outlet context={{ user, meta, reloadMeta } satisfies ShellContext} />}
        </div>
      </main>
    </div>
  );
}
