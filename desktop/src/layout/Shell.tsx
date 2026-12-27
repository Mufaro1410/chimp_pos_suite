import { P } from '@chimppos/core';
import { useEffect, useState, type ReactNode } from 'react';
import { OfflineBanner, OfflineStatus, useMyWaiting } from './Offline';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useShopBasics } from '../lib/hooks';
import { useAuth, useClient } from '../lib/session';
import { Button } from '../ui';
import { useToast } from '../ui/toast';
import { SidebarBrand } from './Brand';

interface NavItem { to: string; label: string; perm: string; end?: boolean }
const NAV: { title: string; items: NavItem[] }[] = [
  { title: 'Overview', items: [{ to: '/', label: 'Dashboard', perm: P.dashboardView, end: true }] },
  { title: 'Selling', items: [
    { to: '/pos', label: 'Sell', perm: P.salesCreate },
    { to: '/sales', label: 'Sales history', perm: P.salesView },
    { to: '/quotes', label: 'Quotes', perm: P.salesView },
    { to: '/laybys', label: 'Lay-bys', perm: P.salesView },
    { to: '/cash', label: 'Cash registers', perm: P.cashView },
  ] },
  { title: 'Catalogue', items: [
    { to: '/products', label: 'Products', perm: P.productsView },
    { to: '/categories', label: 'Categories', perm: P.categoriesView },
  ] },
  { title: 'Inventory', items: [
    { to: '/inventory', label: 'Stock & movements', perm: P.inventoryView },
    { to: '/purchases', label: 'Purchase orders', perm: P.purchasesView },
  ] },
  { title: 'People', items: [
    { to: '/customers', label: 'Customers', perm: P.customersView },
    { to: '/suppliers', label: 'Suppliers', perm: P.suppliersView },
  ] },
  { title: 'Money & reports', items: [
    { to: '/expenses', label: 'Expenses', perm: P.expensesView },
    { to: '/reports', label: 'Reports', perm: P.reportsView },
  ] },
  { title: 'Administration', items: [
    { to: '/users', label: 'Users & roles', perm: P.usersView },
    { to: '/settings', label: 'Settings', perm: P.dashboardView },
    { to: '/fiscal', label: 'Fiscalisation', perm: P.fiscalView },
    { to: '/sync', label: 'Sync issues', perm: P.syncUse },
    { to: '/audit', label: 'Audit log', perm: P.auditView },
  ] },
];

export function Shell() {
  const { user, can } = useAuth();
  const { auth } = useClient();
  const shop = useShopBasics();
  const navigate = useNavigate();
  const toast = useToast();
  const myWaiting = useMyWaiting();
  // narrow windows: the menu slides over the page; wide windows: the menu button hides or shows it
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(loadHidden);
  const [menu, setMenu] = useState(false);

  // a drawer left open while the window grows would otherwise stay over the page
  useEffect(() => {
    if (!narrow) setOpen(false);
  }, [narrow]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function toggleMenu() {
    if (narrow) return setOpen((o) => !o);
    setHidden((h) => {
      saveHidden(!h);
      return !h;
    });
  }
  const menuLabel = narrow ? (open ? 'Close menu' : 'Open menu') : hidden ? 'Show menu' : 'Hide menu';

  return (
    <div className={`shell ${hidden ? 'collapsed' : ''}`}>
      {narrow && open && <div className="backdrop" data-testid="menu-backdrop" onClick={() => setOpen(false)} />}
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation" onClick={() => setOpen(false)}>
        <SidebarBrand />
        {NAV.map((g) => {
          const items = g.items.filter((i) => can(i.perm));
          if (!items.length) return null;
          return (
            <nav key={g.title} className="nav-group" aria-label={g.title}>
              <div className="nav-title">{g.title}</div>
              {items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>{i.label}</NavLink>
              ))}
            </nav>
          );
        })}
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="row">
            <Button className="menu-btn" variant="ghost" aria-label={menuLabel} title={menuLabel} aria-expanded={narrow ? open : !hidden} onClick={toggleMenu}>☰</Button>
            <strong>{shop?.name ?? ' '}</strong>
          </div>
          <div className="row" style={{ position: 'relative' }}>
            <OfflineStatus />
            <Button variant="ghost" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
              {user?.name} <span className="muted">· {user?.roles.join(', ')}</span> ▾
            </Button>
            {menu && (
              <div className="card" role="menu" style={{ position: 'absolute', right: 0, top: '110%', minWidth: 230, zIndex: 40, padding: 6 }} onClick={() => setMenu(false)}>
                <MenuItem onClick={() => navigate('/account/password')}>Change password</MenuItem>
                <MenuItem onClick={() => {
                  // sales made offline go to the server in their maker's own session
                  if (myWaiting > 0) {
                    toast.error(`${myWaiting} sale${myWaiting === 1 ? '' : 's'} you made offline ${myWaiting === 1 ? 'is' : 'are'} not sent yet. Sign out once ${myWaiting === 1 ? 'it is' : 'they are'} sent (Settings → Working offline), or they wait until you sign in again.`);
                    navigate('/settings');
                    return;
                  }
                  void auth.logout();
                }}>Sign out</MenuItem>
                <MenuItem onClick={() => void auth.logoutAll()}>Sign out of all devices</MenuItem>
              </div>
            )}
          </div>
        </header>
        <OfflineBanner />
        <main className="content"><Outlet /></main>
      </div>
    </div>
  );
}

function MenuItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button role="menuitem" className="btn ghost" style={{ width: '100%', justifyContent: 'flex-start' }} onClick={onClick}>{children}</button>;
}

const NARROW = '(max-width: 900px)';
const HIDDEN_KEY = 'chimppos.sidebar.hidden';

function useNarrow() {
  const query = () => typeof window !== 'undefined' && !!window.matchMedia?.(NARROW).matches;
  const [narrow, setNarrow] = useState(query);
  useEffect(() => {
    const m = window.matchMedia?.(NARROW);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

function loadHidden() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

function saveHidden(v: boolean) {
  try {
    localStorage.setItem(HIDDEN_KEY, v ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
}
