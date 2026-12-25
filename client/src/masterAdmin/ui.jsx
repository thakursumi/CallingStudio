import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowUpRight, CheckCircle2, CircleHelp, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { displayNumber, masterApi, titleCase } from './api.js';

export const masterPath = (path = '') => `/master-admin${path ? `/${path}` : ''}`;

export function PageHeading({ title, detail, children, eyebrow }) {
  return <div className="ma-page-heading">
    <div>{eyebrow && <div className="ma-eyebrow">{eyebrow}</div>}<h1>{title}</h1>{detail && <p>{detail}</p>}</div>
    {children && <div className="ma-actions">{children}</div>}
  </div>;
}

export function Panel({ title, detail, action, children, className = '' }) {
  return <section className={`ma-panel ${className}`}>
    {title && <header className="ma-panel-head"><div><h2>{title}</h2>{detail && <p>{detail}</p>}</div>{action}</header>}
    {children}
  </section>;
}

export function Pill({ value, tone }) {
  const state = String(value || 'unknown').toLowerCase();
  const color = tone || (['active', 'operational', 'verified', 'ready', 'published', 'registered', 'completed', 'resolved', 'live'].includes(state) ? 'green'
    : ['degraded', 'paused', 'scheduled', 'trialing', 'invited', 'maintenance', 'failed', 'escalated', 'blocked', 'unverified'].includes(state) ? 'amber'
      : ['outage', 'suspended', 'cancelled'].includes(state) ? 'red'
        : ['running', 'connected', 'in_progress', 'open'].includes(state) ? 'indigo' : 'neutral');
  return <span className={`ma-pill ma-pill-${color}`}><span aria-hidden="true" />{titleCase(value || 'Unknown')}</span>;
}

export function Field({ label, hint, children }) {
  return <label className="ma-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function ActionButton({ primary = false, danger = false, children, ...props }) {
  return <button type="button" className={`ma-button ${primary ? 'ma-primary' : ''} ${danger ? 'ma-danger' : ''}`} {...props}>{children}</button>;
}
export function SearchField({ value, change, label = 'Search', placeholder = label }) {
  return <label className="ma-search-field"><Search size={16} aria-hidden="true" /><input type="search" aria-label={label}
    placeholder={placeholder} value={value} onChange={(event) => change(event.target.value)} /></label>;
}
export function Empty({ title = 'Nothing to show', detail, icon: Icon = CircleHelp, children }) {
  return <div className="ma-empty"><span className="ma-empty-icon"><Icon size={21} aria-hidden="true" /></span>
    <h3>{title}</h3>{detail && <p>{detail}</p>}{children}</div>;
}
export function Notice({ error, success, children }) {
  const Icon = error ? AlertCircle : success ? CheckCircle2 : CircleHelp;
  if (!error && !success && !children) return null;
  return <div className={`ma-notice ${error ? 'ma-error' : success ? 'ma-success' : ''}`} role={error ? 'alert' : 'status'}>
    <Icon size={17} aria-hidden="true" /><span>{error || success || children}</span>
  </div>;
}
export function Load({ state, children }) {
  return <>
    {state.error && <div className="ma-toolbar"><Notice error={state.error} /><ActionButton onClick={state.refresh}><RefreshCw size={15} /> Retry</ActionButton></div>}
    {state.loading && !state.data ? <div role="status" className="ma-loading"><Loader2 size={20} /> Loading</div> : state.data ? children(state.data) : null}
  </>;
}

export function Table({ columns, rows, rowKey, emptyTitle, emptyDetail, caption = 'Results', pageSize = 25 }) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(pages, page);
  if (!rows.length) return <Empty title={emptyTitle || 'No records found'} detail={emptyDetail} />;
  return <>
    <div className="ma-table-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="ma-table">
        <caption className="ma-sr-only">{caption}</caption>
        <thead><tr>{columns.map((column) => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
        <tbody>{rows.slice((safePage - 1) * pageSize, safePage * pageSize).map((row, index) => <tr key={rowKey(row, index)}>
          {columns.map((column) => <td key={column.key}>{column.render ? column.render(row) : (row[column.key] ?? '—')}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {pages > 1 && <div className="ma-pagination"><span>{displayNumber(rows.length)} records · Page {safePage} of {pages}</span>
      <ActionButton disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>Previous</ActionButton>
      <ActionButton disabled={safePage >= pages} onClick={() => setPage(safePage + 1)}>Next</ActionButton>
    </div>}
  </>;
}

export function TextLink({ to, children }) {
  return <Link className="ma-text-link" to={to}>{children}<ArrowUpRight size={14} aria-hidden="true" /></Link>;
}

export function Modal({ title, children, onClose, wide = false }) {
  const ref = useRef(null);
  const label = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} aria-labelledby={label} className={`ma-modal ${wide ? 'ma-modal-wide' : ''}`}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><h2 id={label}>{title}</h2><button className="ma-icon-button" aria-label="Close dialog" onClick={onClose}><X size={19} /></button></header>
    {children}
  </dialog>;
}

export function Confirm({ title, description, label = 'Confirm', danger = false, onClose, onSubmit }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Modal title={title} onClose={() => !busy && onClose()}>
    <form className="ma-modal-form" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      setError('');
      try { await onSubmit({ confirm: true, reason: reason.trim() }); onClose(); }
      catch (failure) { setError(failure.message); }
      finally { setBusy(false); }
    }}>
      {description && <p className="ma-muted">{description}</p>}
      <Field label="Reason" hint="Saved in the platform audit log."><textarea required minLength={8} maxLength={500} rows={3}
        value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <Notice error={error} />
      <div className="ma-actions ma-end"><ActionButton disabled={busy} onClick={onClose}>Cancel</ActionButton>
        <ActionButton type="submit" primary danger={danger} disabled={busy || reason.trim().length < 8}>{busy ? 'Working…' : label}</ActionButton></div>
    </form>
  </Modal>;
}

export function useMasterMutation(after) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const run = async (path, options, message = 'Saved') => {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const data = await masterApi(path, options);
      setSuccess(message);
      after?.();
      return data;
    } catch (failure) {
      setError(failure.message);
      throw failure;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, success };
}
