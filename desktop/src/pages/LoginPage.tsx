import { useState, type FormEvent } from 'react';
import { clearConfig } from '../lib/config';
import { isWebApp } from '../lib/platform';
import { errorMessage } from '../lib/errors';
import { useAuth, useClient, useConfig } from '../lib/session';
import { Alert, Button, TextField } from '../ui';
import { CHIMP_MARK } from '../layout/Brand';

export function LoginPage({ onChangeServer }: { onChangeServer: () => void }) {
  const { auth } = useClient();
  const { offline } = useAuth();
  const config = useConfig();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await auth.login(username, password);
    } catch (err) {
      setError(errorMessage(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <form noValidate className="card auth-card stack" onSubmit={submit} aria-label="Sign in">
        <img className="auth-mark" src={CHIMP_MARK} alt="" />
        <div><h1>Sign in</h1><p className="muted mono" style={{ margin: '6px 0 0', fontSize: 12 }}>{config.baseUrl}</p></div>
        {offline && <Alert tone="info">Cannot reach the server right now. Your previous session will resume when it is back.</Alert>}
        {error && <Alert>{error}</Alert>}
        <TextField label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus required />
        <TextField label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        <Button variant="primary" type="submit" loading={busy}>Sign in</Button>
        <div className="row spread">
          <Button variant="ghost" small onClick={() => setHelp((h) => !h)}>Forgot password?</Button>
          <Button variant="ghost" small onClick={() => { clearConfig(); onChangeServer(); }}>{isWebApp() ? 'Change shop' : 'Change server'}</Button>
        </div>
        {help && <Alert tone="info">Ask a manager or the shop owner to reset your password (Users → reset password). You will be asked to choose a new one when you sign in.</Alert>}
      </form>
    </div>
  );
}
