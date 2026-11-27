import type { ReactNode } from 'react';
import { useAuth } from '../lib/session';
import { Alert, PageHeader } from '../ui';

/** Hides a whole screen from users who lack the permission (the server enforces it too). */
export function RequirePermission({ perm, children }: { perm: string; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(perm)) {
    return (
      <>
        <PageHeader title="No access" />
        <Alert tone="info">Your role does not include access to this page. Ask the shop owner if you need it.</Alert>
      </>
    );
  }
  return <>{children}</>;
}
