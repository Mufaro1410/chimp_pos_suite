import { P } from '@chimppos/core';
import { useEffect, useState } from 'react';
import { HashRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { RequirePermission } from './layout/Guard';
import { Shell } from './layout/Shell';
import { loadConfig, loadWebConfig, type AppConfig } from './lib/config';
import { isWebApp } from './lib/platform';
import { ClientProvider, useAuth, useClient } from './lib/session';
import { AuditPage, SyncPage } from './pages/ActivityPages';
import { CashPage } from './pages/CashPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { InventoryPage } from './pages/InventoryPage';
import { LoginPage } from './pages/LoginPage';
import { PosPage } from './pages/PosPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { ReportsPage } from './pages/ReportsPage';
import { FiscalPage } from './pages/FiscalPage';
import { SettingsPage } from './pages/SettingsPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { UsersPage } from './pages/UsersPage';
import { ProductsPage } from './pages/ProductsPage';
import { SalesPage } from './pages/SalesPage';
import { QuotesPage } from './pages/QuotesPage';
import { LaybysPage } from './pages/LaybysPage';
import { SetupPage } from './pages/SetupPage';
import { Spinner } from './ui';
import { ToastProvider } from './ui/toast';

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(() => (isWebApp() ? loadWebConfig() : loadConfig()));
  if (!config) return <SetupPage onDone={setConfig} />;
  return (
    <ClientProvider config={config}>
      <ToastProvider>
        <AuthGate onChangeServer={() => setConfig(null)} />
      </ToastProvider>
    </ClientProvider>
  );
}

function AuthGate({ onChangeServer }: { onChangeServer: () => void }) {
  const { auth } = useClient();
  const { status, mustChangePassword } = useAuth();

  useEffect(() => {
    void auth.restore().catch(() => undefined);
  }, [auth]);

  // Whoever signs in next starts at the dashboard, not on the previous person's last page.
  useEffect(() => {
    if (status === 'signed_out' && window.location.hash && window.location.hash !== '#/') {
      window.location.hash = '#/';
    }
  }, [status]);

  if (status === 'initializing') {
    return <div className="auth-wrap"><Spinner label="Restoring your session" /></div>;
  }
  if (status === 'signed_out') return <LoginPage onChangeServer={onChangeServer} />;
  if (mustChangePassword) return <ChangePasswordPage forced />;

  return (
    <HashRouter>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<RequirePermission perm={P.dashboardView}><DashboardPage /></RequirePermission>} />
          <Route path="products" element={<RequirePermission perm={P.productsView}><ProductsPage /></RequirePermission>} />
          <Route path="categories" element={<RequirePermission perm={P.categoriesView}><CategoriesPage /></RequirePermission>} />
          <Route path="inventory" element={<RequirePermission perm={P.inventoryView}><InventoryPage /></RequirePermission>} />
          <Route path="pos" element={<RequirePermission perm={P.salesCreate}><PosPage /></RequirePermission>} />
          <Route path="sales" element={<RequirePermission perm={P.salesView}><SalesPage /></RequirePermission>} />
          <Route path="quotes" element={<RequirePermission perm={P.salesView}><QuotesPage /></RequirePermission>} />
          <Route path="laybys" element={<RequirePermission perm={P.salesView}><LaybysPage /></RequirePermission>} />
          <Route path="cash" element={<RequirePermission perm={P.cashView}><CashPage /></RequirePermission>} />
          <Route path="customers" element={<RequirePermission perm={P.customersView}><CustomersPage /></RequirePermission>} />
          <Route path="suppliers" element={<RequirePermission perm={P.suppliersView}><SuppliersPage /></RequirePermission>} />
          <Route path="purchases" element={<RequirePermission perm={P.purchasesView}><PurchasesPage /></RequirePermission>} />
          <Route path="expenses" element={<RequirePermission perm={P.expensesView}><ExpensesPage /></RequirePermission>} />
          <Route path="reports" element={<RequirePermission perm={P.reportsView}><ReportsPage /></RequirePermission>} />
          <Route path="users" element={<RequirePermission perm={P.usersView}><UsersPage /></RequirePermission>} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="fiscal" element={<RequirePermission perm={P.fiscalView}><FiscalPage /></RequirePermission>} />
          <Route path="sync" element={<RequirePermission perm={P.syncUse}><SyncPage /></RequirePermission>} />
          <Route path="audit" element={<RequirePermission perm={P.auditView}><AuditPage /></RequirePermission>} />
          <Route path="account/password" element={<PasswordRoute />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}

function PasswordRoute() {
  const navigate = useNavigate();
  return <ChangePasswordPage onDone={() => navigate('/')} />;
}
