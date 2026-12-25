import { useEffect, useState } from 'react';
import { apiFetch, formatDateTime } from '../../lib/api.js';

const formClass = 'rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950';
const buttonClass = 'w-fit rounded-lg bg-teal-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
const emptyTicket = { subject: '', message: '', priority: 'normal', category: 'general' };

export default function WorkspaceSupportPage({ notices }) {
  const [tickets, setTickets] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyTicket);
  const [reply, setReply] = useState('');
  const [selected, setSelected] = useState('');
  const ticket = tickets?.find((row) => row.recordId === selected);
  useEffect(() => {
    if (notices) return undefined;
    const controller = new AbortController();
    apiFetch('/api/support/tickets', { signal: controller.signal, retryOnNetworkError: false })
      .then((result) => setTickets(result.tickets || []))
      .catch((failure) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [notices]);
  if (notices) return <div className="space-y-4">
    <h1 className="text-2xl font-bold">Platform announcements</h1>
    {notices.length ? notices.map((notice) => <article key={notice.id} className="app-surface rounded-xl border p-4">
      <h2 className="font-semibold">{notice.title}</h2><time className="text-xs text-slate-500">{formatDateTime(notice.createdAt)}</time>
      <p className="mt-2 whitespace-pre-wrap text-sm">{notice.detail}</p></article>) : <p className="text-sm text-slate-500">No announcements for this workspace.</p>}
  </div>;
  return <div className="space-y-4">
    <h1 className="text-2xl font-bold">Workspace support</h1>
    {error && <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200" role="alert">{error}</p>}
    {!tickets && !error && <p role="status">Loading tickets…</p>}
    {tickets && <div className="grid gap-4 lg:grid-cols-2">
      <section className="app-surface min-w-0 space-y-3 rounded-xl border p-4">
        <h2 className="font-semibold">Support tickets</h2>
        {tickets.length === 0 && <p className="text-sm text-slate-500">No support tickets yet.</p>}
        {tickets.map((row) => <button type="button" key={row.recordId}
          onClick={() => { setSelected(row.recordId); setReply(''); }}
          className="block w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-sm font-semibold dark:border-slate-700">
          {row.value.subject}<small className="ml-2 font-normal capitalize text-slate-500">{row.value.status}</small></button>)}
        {ticket && <div className="space-y-2">
          {ticket.value.messages.map((message) => <article key={message.id} className="rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-950">
            <strong>{message.actor}</strong><time className="ml-2 text-xs text-slate-500">{formatDateTime(message.at)}</time>
            <p className="mt-1 whitespace-pre-wrap break-words">{message.text}</p></article>)}
          {ticket.value.status !== 'resolved' && <form className="space-y-2" onSubmit={async (event) => {
            event.preventDefault(); setBusy(true); setError('');
            try {
              const result = await apiFetch(`/api/support/tickets/${ticket.recordId}/reply`, {
                method: 'POST', retryOnNetworkError: false, body: JSON.stringify({ message: reply, expectedRevision: ticket.revision })
              });
              setTickets((rows) => rows.map((row) => row.recordId === ticket.recordId ? result.ticket : row));
              setReply('');
            } catch (failure) { setError(failure.message); } finally { setBusy(false); }
          }}>
            <label className="grid gap-1 text-sm">Reply<textarea required maxLength={4000} rows={3} className={formClass}
              value={reply} onChange={(e) => setReply(e.target.value)} /></label>
            <button className={buttonClass} disabled={busy}>Send reply</button>
          </form>}
        </div>}
      </section>
      <form className="app-surface grid content-start gap-3 rounded-xl border p-4 text-sm" onSubmit={async (event) => {
        event.preventDefault(); setBusy(true); setError('');
        try {
          const result = await apiFetch('/api/support/tickets', { method: 'POST', retryOnNetworkError: false, body: JSON.stringify(form) });
          setTickets((rows) => [result.ticket, ...rows]); setSelected(result.ticket.recordId); setForm(emptyTicket);
        } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }}>
        <h2 className="text-base font-semibold">Create ticket</h2>
        <label className="grid gap-1">Subject<input required maxLength={160} className={formClass} value={form.subject}
          onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>
        <label className="grid gap-1">Category<select className={`${formClass} capitalize`} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
          {['general', 'technical', 'billing', 'configuration'].map((item) => <option key={item} value={item} className="capitalize">{item[0].toUpperCase() + item.slice(1)}</option>)}</select></label>
        <label className="grid gap-1">Message<textarea required maxLength={4000} rows={5} className={formClass} value={form.message}
          onChange={(e) => setForm({ ...form, message: e.target.value })} /></label>
        <button className={buttonClass} disabled={busy}>Create ticket</button>
      </form>
    </div>}
  </div>;
}
