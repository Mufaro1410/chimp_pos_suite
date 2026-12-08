import { P, type Location, type Permission, type Role, type UserRow } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useLocations } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, CheckField, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SelectField, Spinner, Tabs, TextField } from '../ui';
import { useToast } from '../ui/toast';

function passwordProblem(pw: string, username: string): string | null {
  if (pw.length < 15) return 'Passwords must be at least 15 characters (a short sentence works well).';
  if (pw.length > 128) return 'Passwords can be at most 128 characters.';
  if (username && pw.toLowerCase() === username.toLowerCase()) return 'The password cannot be the username.';
  return null;
}

export function UsersPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title="Users & roles" subtitle="Who can sign in, and what each role is allowed to do."
        actions={tab === 'users' && can(P.usersManage) && <Button variant="primary" onClick={() => setCreating(true)}>New user</Button>} />
      {can(P.rolesView) && <Tabs tabs={[{ id: 'users', label: 'Users' }, { id: 'roles', label: 'Roles & permissions' }]} value={tab} onChange={setTab} />}
      {tab === 'users' ? <UsersTab /> : <RolesTab />}
      {creating && <UserForm onClose={() => setCreating(false)} />}
    </>
  );
}

function useRoles() {
  const api = useApi();
  const { can } = useAuth();
  return useQuery({ queryKey: ['roles'], enabled: can(P.rolesView), queryFn: () => api.roles.list() });
}

function UsersTab() {
  const api = useApi();
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<UserRow | null>(null);
  const q = useQuery({ queryKey: ['users', page], queryFn: ({ signal }) => api.users.page({ page, pageSize: 25, signal }), placeholderData: keepPreviousData });
  const branches = useLocations().data ?? [];
  return (
    <div className="card">
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <>
          <DataTable caption="Users" loading={q.isPending} rows={q.data?.items} rowKey={(u) => u.id} onRowClick={setOpen}
            empty={<EmptyState title="No users" />}
            columns={[
              { key: 'n', header: 'Name', render: (u) => <strong>{u.name}</strong> },
              { key: 'u', header: 'Username', render: (u) => <span className="mono">{u.username}</span> },
              { key: 'r', header: 'Roles', render: (u) => u.roles.map((r) => r.name).join(', ') },
              ...(branches.length > 1 ? [{ key: 'b', header: 'Branches', render: (u: UserRow) => branchNames(u, branches) }] : []),
              { key: 's', header: 'Status', render: (u) => <Badge tone={u.status === 'active' ? 'success' : 'neutral'}>{u.status}</Badge> },
              { key: 'l', header: 'Last sign-in', render: (u) => fmtDateTime(u.last_login_at) },
            ]} />
          <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
        </>
      )}
      {open && <UserDetail user={open} onChanged={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function branchNames(u: UserRow, branches: Location[]): string {
  if (u.all_locations) return 'All branches';
  const names = u.location_ids.map((id) => branches.find((b) => b.id === id)?.name).filter(Boolean);
  return names.length ? names.join(', ') : 'None';
}

/** Where a user works: every branch, or only some (and then they see only those branches' tills and stock). */
function BranchesCard({ user, onSaved, setError }: { user: UserRow; onSaved: (u: UserRow) => void; setError: (e: string | null) => void }) {
  const api = useApi();
  const branches = (useLocations().data ?? []).filter((b) => b.is_active || user.location_ids.includes(b.id));
  const [all, setAll] = useState(user.all_locations);
  const [ids, setIds] = useState<number[]>(user.location_ids);
  const m = useMutation({
    mutationFn: () => api.users.setLocations(user.id, all ? { all_locations: true } : { all_locations: false, location_ids: ids }),
    onSuccess: onSaved, onError: (e) => setError(errorMessage(e)),
  });
  if (branches.length < 2 && user.all_locations) return null;
  return (
    <div className="card card-pad stack" style={{ boxShadow: 'none' }}>
      <div className="section-title">Branches</div>
      <SelectField label="Works at" value={all ? 'all' : 'some'} onChange={(e) => setAll(e.target.value === 'all')}>
        <option value="all">Every branch</option>
        <option value="some">Only these branches</option>
      </SelectField>
      {!all && (
        <div className="stack" style={{ gap: 6 }} role="group" aria-label="Branches">
          {branches.map((b) => (
            <CheckField key={b.id} label={b.name} checked={ids.includes(b.id)}
              onChange={(e) => setIds(e.target.checked ? [...ids, b.id] : ids.filter((x) => x !== b.id))} />
          ))}
        </div>
      )}
      <div className="muted">{all ? `${user.name} can use every branch’s tills, stock and sales.` : `${user.name} sees and uses only these branches’ tills, stock, sales, transfers and counts. Reports still cover the whole shop.`}</div>
      <div><Button loading={m.isPending} onClick={() => { setError(null); if (!all && !ids.length) return setError('Choose at least one branch.'); m.mutate(); }}>Save branches</Button></div>
    </div>
  );
}

function RolePicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const roles = useRoles();
  if (roles.isPending) return <Spinner />;
  return (
    <div className="stack" style={{ gap: 6 }} role="group" aria-label="Roles">
      {(roles.data ?? []).filter((r) => r.is_active).map((r) => (
        <CheckField key={r.id} label={`${r.name}${r.description ? ` — ${r.description}` : ''}`} checked={value.includes(r.id)}
          onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((x) => x !== r.id))} />
      ))}
    </div>
  );
}

function UserForm({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', username: '', email: '', password: '', confirm: '' });
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.users.create({ name: f.name.trim(), username: f.username.trim(), email: f.email.trim() || null, initial_password: f.password, role_ids: roleIds }),
    onSuccess: () => { toast.success(`${f.name} can now sign in as “${f.username}”`); void qc.invalidateQueries({ queryKey: ['users'] }); void qc.invalidateQueries({ queryKey: ['user-names'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!f.name.trim() || !f.username.trim()) return setError('Name and username are required.');
    const pw = passwordProblem(f.password, f.username.trim());
    if (pw) return setError(pw);
    if (f.password !== f.confirm) return setError('The passwords do not match.');
    if (!roleIds.length) return setError('Choose at least one role.');
    m.mutate();
  }
  return (
    <Modal title="New user" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Create user</Button></>}>
      <div className="stack" aria-label="New user">
        {error && <Alert>{error}</Alert>}
        <div className="form-grid">
          <TextField label="Full name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <TextField label="Username" autoComplete="off" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
          <TextField className="full" label="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} hint="Optional" />
          <TextField label="Temporary password" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} hint="At least 15 characters" />
          <TextField label="Confirm password" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </div>
        <div className="section-title">Roles</div>
        <RolePicker value={roleIds} onChange={setRoleIds} />
      </div>
    </Modal>
  );
}

function UserDetail({ user, onChanged, onClose }: { user: UserRow; onChanged: (u: UserRow) => void; onClose: () => void }) {
  const api = useApi();
  const { can, user: me } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email ?? '');
  const [status, setStatus] = useState(user.status);
  const [roleIds, setRoleIds] = useState(user.roles.map((r) => r.id));
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const self = me?.user_id === user.id;
  const done = (u: UserRow | void, msg: string) => { toast.success(msg); void qc.invalidateQueries({ queryKey: ['users'] }); void qc.invalidateQueries({ queryKey: ['user-names'] }); if (u) onChanged(u); };
  const save = useMutation({
    mutationFn: () => api.users.update(user.id, { expected_version: user.version, name: name.trim(), email: email.trim() || null, status }),
    onSuccess: (u) => done(u, 'Saved'), onError: (e) => setError(errorMessage(e)),
  });
  const roles = useMutation({ mutationFn: () => api.users.setRoles(user.id, roleIds), onSuccess: (u) => done(u, 'Roles updated'), onError: (e) => setError(errorMessage(e)) });
  const reset = useMutation({
    mutationFn: () => api.users.resetPassword(user.id, { new_password: pw, require_change: true }),
    onSuccess: () => { setPw(''); done(undefined, `Password reset. ${user.name} must choose a new one at the next sign-in.`); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title={user.name} onClose={onClose} wide>
      <div className="stack" aria-label="User">
        {error && <Alert>{error}</Alert>}
        <div className="muted">Username <span className="mono">{user.username}</span> · last sign-in {fmtDateTime(user.last_login_at)}</div>
        {can(P.usersManage) && (
          <div className="card card-pad stack" style={{ boxShadow: 'none' }}>
            <div className="form-grid">
              <TextField label="Full name" value={name} onChange={(e) => setName(e.target.value)} />
              <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              <SelectField label="Status" value={status} onChange={(e) => setStatus(e.target.value)} disabled={self} hint={self ? 'You cannot deactivate yourself' : 'Inactive users cannot sign in'}>
                <option value="active">Active</option><option value="inactive">Inactive</option><option value="suspended">Suspended</option>
              </SelectField>
            </div>
            <div><Button variant="primary" loading={save.isPending} onClick={() => { setError(null); if (!name.trim()) return setError('Enter a name.'); save.mutate(); }}>Save</Button></div>
          </div>
        )}
        {can(P.rolesManage) && (
          <div className="card card-pad stack" style={{ boxShadow: 'none' }}>
            <div className="section-title">Roles</div>
            <RolePicker value={roleIds} onChange={setRoleIds} />
            <div><Button loading={roles.isPending} onClick={() => { setError(null); if (!roleIds.length) return setError('A user needs at least one role.'); roles.mutate(); }}>Save roles</Button></div>
          </div>
        )}
        {can(P.usersManage) && !self && <BranchesCard user={user} setError={setError} onSaved={(u) => done(u, 'Branches updated')} />}
        {can(P.usersManage) && !self && (
          <div className="card card-pad stack" style={{ boxShadow: 'none' }}>
            <div className="section-title">Reset password</div>
            <div className="muted">Set a temporary password and tell it to {user.name}. They will be asked to choose their own at the next sign-in, and are signed out everywhere now.</div>
            <div className="row wrap" style={{ alignItems: 'flex-end' }}>
              <TextField label="Temporary password" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <Button loading={reset.isPending} onClick={() => { setError(null); const p = passwordProblem(pw, user.username); if (p) return setError(p); reset.mutate(); }}>Reset password</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ----------------------------------------------------------------------- roles */

/** Permissions only the owner role may hold; the server refuses them on custom roles. */
const OWNER_ONLY = ['roles.manage', 'settings.manage'];

function RolesTab() {
  const roles = useRoles();
  const { can } = useAuth();
  const [open, setOpen] = useState<Role | null>(null);
  const [creating, setCreating] = useState<Role | 'blank' | null>(null);
  return (
    <div className="stack">
    {can(P.rolesManage) && <div><Button variant="primary" onClick={() => setCreating('blank')}>New role</Button></div>}
    <div className="card">
      {roles.isError ? <ErrorBox message={errorMessage(roles.error)} onRetry={() => roles.refetch()} /> : (
        <DataTable caption="Roles" loading={roles.isPending} rows={roles.data} rowKey={(r) => r.id} onRowClick={setOpen}
          columns={[
            { key: 'n', header: 'Role', render: (r) => <><strong>{r.name}</strong> {r.is_system_role && <Badge tone="info">Built-in</Badge>}</> },
            { key: 'd', header: 'Description', render: (r) => r.description ?? '' },
            { key: 'p', header: 'Permissions', align: 'right', render: (r) => r.permissions.length },
          ]} />
      )}
      {open && <RoleEditor role={open} onClose={() => setOpen(null)} onCopy={() => { setCreating(open); setOpen(null); }} />}
      {creating && <RoleEditor role={null} base={creating === 'blank' ? null : creating} onClose={() => setCreating(null)} />}
    </div>
    </div>
  );
}

function RoleEditor({ role, base, onClose, onCopy }: { role: Role | null; base?: Role | null; onClose: () => void; onCopy?: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const perms = useQuery({ queryKey: ['permissions'], queryFn: () => api.permissions.list() });
  const creating = role === null;
  const [ids, setIds] = useState<string[]>((role ?? base)?.permissions.filter((p) => creating ? !OWNER_ONLY.includes(p.permission_key) : true).map((p) => p.id) ?? []);
  const [name, setName] = useState(base ? `${base.name} (custom)` : '');
  const [description, setDescription] = useState(base?.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const editable = can(P.rolesManage) && (creating || !role.is_system_role);
  const m = useMutation({
    mutationFn: () => creating
      ? api.roles.create({ name: name.trim(), description: description.trim() || null, permission_ids: ids })
      : api.roles.setPermissions(role.id, { expected_version: role.version, permission_ids: ids }),
    onSuccess: (r) => { toast.success(creating ? `Role “${r.name}” created` : `${r.name} updated. Changes apply at each user’s next request.`); void qc.invalidateQueries({ queryKey: ['roles'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  const groups: Record<string, Permission[]> = {};
  for (const p of perms.data ?? []) (groups[p.resource] ??= []).push(p);
  return (
    <Modal title={creating ? 'New role' : `${role.name} permissions`} onClose={onClose} wide
      footer={<>
        {!creating && role.is_system_role && can(P.rolesManage) && onCopy && <Button onClick={onCopy}>Copy as new role</Button>}
        <Button onClick={onClose}>{editable ? 'Cancel' : 'Close'}</Button>
        {editable && <Button variant="primary" loading={m.isPending} onClick={() => { setError(null); if (creating && !name.trim()) return setError('Give the role a name.'); m.mutate(); }}>{creating ? 'Create role' : 'Save permissions'}</Button>}
      </>}>
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        {!creating && role.is_system_role && <Alert tone="info">Built-in roles cannot be changed{can(P.rolesManage) ? ': use “Copy as new role” to make an adjusted version, then give it to people instead.' : '.'}</Alert>}
        {creating && (
          <div className="form-grid">
            <TextField label="Role name" value={name} onChange={(e) => setName(e.target.value)} />
            <TextField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        )}
        {perms.isPending ? <Spinner /> : (
          <div className="grid two">
            {Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)).map(([res, list]) => (
              <div key={res} className="stack" style={{ gap: 4 }}>
                <div className="section-title">{res.replace(/_/g, ' ')}</div>
                {list.map((p) => {
                  const ownerOnly = OWNER_ONLY.includes(p.permission_key);
                  return (
                    <CheckField key={p.id} label={`${p.description ?? p.permission_key}${ownerOnly && editable ? ' (owner only)' : ''}`} checked={ids.includes(p.id)} disabled={!editable || ownerOnly}
                      onChange={(e) => setIds(e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id))} />
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
