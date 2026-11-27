import { P } from '@chimppos/core';
import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useShopBasics } from '../lib/hooks';
import { useAuth, useClient } from '../lib/session';
import { Button } from '../ui';

interface NavItem { to: string; label: string; perm: string; end?: boolean }
const NAV: { title: string; items: NavItem[] }[] = [
  { title: 'Overview', items: [{ to: '/', label: 'Dashboard', perm: P.dashboardView, end: true }] },
  { title: 'Selling', items: [
    { to: '/pos', label: 'Sell', perm: P.salesCreate },
    { to: '/sales', label: 'Sales history', perm: P.salesView },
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
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);

  return (
    <div className="shell">
      {open && <div className="backdrop" data-testid="menu-backdrop" onClick={() => setOpen(false)} />}
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation" onClick={() => setOpen(false)}>
        <div className="brand">🐒 ChimpPOS</div>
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
            <Button className="menu-btn" variant="ghost" aria-label="Open menu" onClick={() => setOpen((o) => !o)}>☰</Button>
            <strong>{shop?.name ?? ' '}</strong>
          </div>
          <div style={{ position: 'relative' }}>
            <Button variant="ghost" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
              {user?.name} <span className="muted">· {user?.roles.join(', ')}</span> ▾
            </Button>
            {menu && (
              <div className="card" role="menu" style={{ position: 'absolute', right: 0, top: '110%', minWidth: 230, zIndex: 40, padding: 6 }} onClick={() => setMenu(false)}>
                <MenuItem onClick={() => navigate('/account/password')}>Change password</MenuItem>
                <MenuItem onClick={() => void auth.logout()}>Sign out</MenuItem>
                <MenuItem onClick={() => void auth.logoutAll()}>Sign out of all devices</MenuItem>
              </div>
            )}
          </div>
        </header>
        <main className="content"><Outlet /></main>
      </div>
    </div>
  );
}

function MenuItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button role="menuitem" className="btn ghost" style={{ width: '100%', justifyContent: 'flex-start' }} onClick={onClick}>{children}</button>;
}
