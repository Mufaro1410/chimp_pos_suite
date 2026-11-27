import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

/* ---------- buttons ---------- */
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'danger' | 'ghost' | 'secondary'; small?: boolean; loading?: boolean };
export function Button({ variant = 'secondary', small, loading, children, disabled, className = '', type = 'button', ...rest }: BtnProps) {
  const cls = ['btn', variant !== 'secondary' ? variant : '', small ? 'small' : '', className].filter(Boolean).join(' ');
  return (
    <button type={type} className={cls} disabled={disabled || loading} {...rest}>
      {loading && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
}

/* ---------- form fields ---------- */
interface FieldShell { label: string; hint?: string; error?: string | null; className?: string }
function Shell({ label, hint, error, id, children, className = '' }: FieldShell & { id: string; children: ReactNode }) {
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && <span className="hint">{hint}</span>}
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  );
}
export function TextField({ label, hint, error, className, ...p }: FieldShell & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <input id={id} className="input" aria-invalid={!!error} {...p} />
    </Shell>
  );
}
export function SelectField({ label, hint, error, className, children, ...p }: FieldShell & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <select id={id} className="input" aria-invalid={!!error} {...p}>{children}</select>
    </Shell>
  );
}
export function TextAreaField({ label, hint, error, className, ...p }: FieldShell & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <textarea id={id} className="input" aria-invalid={!!error} {...p} />
    </Shell>
  );
}
export function CheckField({ label, ...p }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="check">
      <input id={id} type="checkbox" {...p} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

/** Search box that reports its value only after the user pauses typing. */
export function SearchInput({ value, onChange, placeholder = 'Search…', label = 'Search', delay = 300 }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string; delay?: number }) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  useEffect(() => {
    if (local === value) return;
    const t = setTimeout(() => onChange(local), delay);
    return () => clearTimeout(t);
  }, [local, value, onChange, delay]);
  const id = useId();
  return (
    <div className="field search">
      <label htmlFor={id} className="sr-only">{label}</label>
      <input id={id} className="input" type="search" placeholder={placeholder} value={local} onChange={(e) => setLocal(e.target.value)} />
    </div>
  );
}

/* ---------- feedback ---------- */
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'success' | 'danger' | 'warn' | 'info'; children: ReactNode }) {
  return <span className={`badge ${tone === 'neutral' ? '' : tone}`}>{children}</span>;
}
export function Alert({ tone = 'error', children }: { tone?: 'error' | 'info' | 'success'; children: ReactNode }) {
  return <div className={`alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <div style={{ marginTop: 6 }}>{children}</div>}
    </div>
  );
}
export function ErrorBox({ message, requestId, onRetry, forbidden }: { message: string; requestId?: string | null; onRetry?: () => void; forbidden?: boolean }) {
  // Retrying cannot fix a missing permission, so do not offer it.
  if (forbidden) return <div className="card-pad"><Alert tone="info">You do not have access to this information. Ask the shop owner if you need it.</Alert></div>;
  return (
    <div className="card-pad stack">
      <Alert>{message}{requestId ? <span className="mono muted"> (ref {requestId})</span> : null}</Alert>
      {onRetry && <div><Button onClick={onRetry}>Try again</Button></div>}
    </div>
  );
}

/* ---------- layout ---------- */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      {actions && <div className="row wrap">{actions}</div>}
    </div>
  );
}
export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'danger' | 'warn' }) {
  return (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className="value" style={tone ? { color: `var(--${tone})` } : undefined}>{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" className="tab" aria-selected={t.id === value} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </div>
  );
}

/* ---------- modal ---------- */
/** Open modals, innermost last: Escape must close only the top one. */
const modalStack: symbol[] = [];

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const id = Symbol('modal');
    modalStack.push(id);
    const previously = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea, button.primary');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === id) onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const i = modalStack.indexOf(id);
      if (i >= 0) modalStack.splice(i, 1);
      previously?.focus?.();
    };
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <Button variant="ghost" small onClick={onClose} aria-label="Close">✕</Button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
export function ConfirmDialog({ title, message, confirmLabel = 'Confirm', danger, busy, onConfirm, onClose }: { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button></>}>
      <div>{message}</div>
    </Modal>
  );
}

/* ---------- table ---------- */
export interface Column<T> { key: string; header: string; render: (row: T) => ReactNode; align?: 'right'; width?: string }
export function DataTable<T>({ columns, rows, rowKey, onRowClick, loading, empty, caption }: { columns: Column<T>[]; rows: T[] | undefined; rowKey: (r: T) => string | number; onRowClick?: (r: T) => void; loading?: boolean; empty?: ReactNode; caption?: string }) {
  return (
    <div className="table-wrap">
      <table className="table">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.align === 'right' ? 'num' : ''} style={c.width ? { width: c.width } : undefined}>{c.header}</th>)}</tr></thead>
        <tbody>
          {loading && !rows?.length
            ? Array.from({ length: 5 }, (_, i) => <tr key={i}>{columns.map((c) => <td key={c.key}><div className="skeleton" /></td>)}</tr>)
            : rows?.map((r) => (
                <tr key={rowKey(r)} className={onRowClick ? 'clickable' : ''} onClick={onRowClick ? () => onRowClick(r) : undefined}
                    onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : undefined} tabIndex={onRowClick ? 0 : undefined}>
                  {columns.map((c) => <td key={c.key} className={c.align === 'right' ? 'num' : ''}>{c.render(r)}</td>)}
                </tr>
              ))}
        </tbody>
      </table>
      {!loading && rows && rows.length === 0 && (empty ?? <EmptyState title="Nothing here yet" />)}
    </div>
  );
}
export function Pager({ page, hasMore, onPage, pageSize, onPageSize, busy }: { page: number; hasMore: boolean; onPage: (p: number) => void; pageSize?: number; onPageSize?: (n: number) => void; busy?: boolean }) {
  return (
    <div className="pager">
      <div className="row">
        <Button small disabled={page === 0 || busy} onClick={() => onPage(page - 1)}>← Previous</Button>
        <span className="muted" aria-live="polite">Page {page + 1}</span>
        <Button small disabled={!hasMore || busy} onClick={() => onPage(page + 1)}>Next →</Button>
      </div>
      {pageSize && onPageSize && (
        <label className="row muted">Rows
          <select className="input" style={{ width: 80, minHeight: 30 }} value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card" aria-label={title}>
      {title && <div className="spread" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}><h2>{title}</h2>{actions}</div>}
      <div className={title ? 'card-pad' : ''}>{children}</div>
    </section>
  );
}
