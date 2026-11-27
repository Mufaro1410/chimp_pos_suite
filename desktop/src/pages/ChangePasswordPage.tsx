import { useState, type FormEvent } from 'react';
import { errorMessage } from '../lib/errors';
import { useClient } from '../lib/session';
import { Alert, Button, TextField } from '../ui';
import { useToast } from '../ui/toast';

/** `forced`: an administrator reset this password, so there is no way out except choosing a new one (or signing out). */
export function ChangePasswordPage({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { auth } = useClient();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (next.length < 15) return setError('The new password must be at least 15 characters.');
    if (next !== confirm) return setError('The new passwords do not match.');
    if (next === cur) return setError('The new password must be different from the current one.');
    setBusy(true);
    try {
      await auth.changePassword(cur, next);
      toast.success('Password changed. Other devices were signed out.');
      onDone?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <form noValidate className="card auth-card stack" onSubmit={submit} aria-label="Change password">
      <div>
        <h1>{forced ? 'Choose a new password' : 'Change password'}</h1>
        {forced && <p className="muted" style={{ margin: '6px 0 0' }}>An administrator reset your password. Choose your own to continue.</p>}
      </div>
      {error && <Alert>{error}</Alert>}
      <TextField label={forced ? 'Temporary password' : 'Current password'} type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required autoFocus />
      <TextField label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} hint="At least 15 characters — a short sentence works well" autoComplete="new-password" required />
      <TextField label="Confirm new password" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
      <div className="row">
        <Button variant="primary" type="submit" loading={busy}>Change password</Button>
        {forced ? <Button variant="ghost" onClick={() => void auth.logout()}>Sign out</Button> : <Button variant="ghost" onClick={onDone}>Cancel</Button>}
      </div>
    </form>
  );
  return forced ? <div className="auth-wrap">{form}</div> : <div style={{ display: 'grid', placeItems: 'start center' }}>{form}</div>;
}
