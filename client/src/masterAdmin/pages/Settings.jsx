import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DatabaseBackup, Plus, ShieldCheck } from 'lucide-react';
import { displayDate, displayNumber, roleLabels, titleCase, useMasterData, workspaceRoles } from '../api.js';
import { ActionButton, Confirm, Empty, Field, Load, Modal, Notice, PageHeading, Panel, Pill, SearchField, Table, useMasterMutation } from '../ui.jsx';
import { Choice, Details } from './Companies.jsx';

const optionsFor = (values) => values.map((id) => ({ id, name: titleCase(id) }));
const companyOptions = (rows) => rows.map((row) => ({ id: row.companyId, name: row.name }));
const defaults = { subject: '', category: 'general', priority: 'normal', message: '', companyId: '' };

export function Tickets({ can }) {
  const [params] = useSearchParams();
  const companyId = params.get('company') || '';
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [id, setId] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ ...defaults, companyId });
  const [action, setAction] = useState('reply');
  const [text, setText] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const state = useMasterData(`/tickets${companyId ? `?companyId=${encodeURIComponent(companyId)}` : ''}`);
  const detail = useMasterData(id ? `/tickets/${id}` : '');
  const companies = useMasterData('/companies');
  const staff = useMasterData(id && can('tickets.edit') ? '/tickets/assignees/list' : '');
  const mutation = useMasterMutation(() => { state.refresh(); detail.refresh(); });
  return <>
    <PageHeading title="Support Tickets" detail="Company requests, assignments and internal notes.">
      {can('tickets.create') && <ActionButton primary onClick={() => setCreating(true)}><Plus size={15} /> New ticket</ActionButton>}
    </PageHeading>
    <Load state={state}>{({ tickets }) => <Panel>
      <div className="ma-toolbar"><SearchField label="Search tickets" value={query} change={setQuery} />
        <select aria-label="Filter ticket status" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All statuses</option>{['open', 'escalated', 'resolved'].map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}
        </select></div>
      <Table rows={tickets.filter((row) => (!filter || row.value.status === filter)
        && `${row.value.subject} ${row.value.company}`.toLowerCase().includes(query.toLowerCase()))}
      rowKey={(row) => row.recordId} columns={[
        { key: 'subject', label: 'Subject', render: (row) => <button className="ma-text-link" onClick={() => setId(row.recordId)}>{row.value.subject}</button> },
        { key: 'company', label: 'Company', render: (row) => row.value.company },
        { key: 'category', label: 'Category', render: (row) => titleCase(row.value.category) },
        { key: 'priority', label: 'Priority', render: (row) => <Pill value={row.value.priority} tone={row.value.priority === 'urgent' ? 'red' : 'neutral'} /> },
        { key: 'status', label: 'Status', render: (row) => <Pill value={row.value.status} /> },
        { key: 'assignee', label: 'Assigned to', render: (row) => row.value.assignee || 'Unassigned' },
        { key: 'createdAt', label: 'Created', render: (row) => displayDate(row.createdAt) }
      ]} emptyTitle="No tickets found" />
    </Panel>}</Load>
    {creating && <Modal title="Create support ticket" onClose={() => setCreating(false)} wide>
      <form className="ma-modal-form" onSubmit={async (event) => {
        event.preventDefault();
        try {
          const result = await mutation.run('/tickets', { method: 'POST', body: form }, 'Ticket created');
          setCreating(false); setId(result.ticket.recordId); setForm({ ...defaults, companyId });
        } catch { /* The dialog displays the error. */ }
      }}>
        <div className="ma-form-grid">
          <Choice required label="Company" placeholder="Choose workspace" value={form.companyId} change={(value) => setForm({ ...form, companyId: value })}
            choices={companyOptions(companies.data?.companies || [])} />
          <Field label="Subject"><input required maxLength={160} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
          <Choice label="Category" value={form.category} change={(category) => setForm({ ...form, category })} choices={optionsFor(['technical', 'billing', 'configuration', 'general'])} />
          <Choice label="Priority" value={form.priority} change={(priority) => setForm({ ...form, priority })} choices={optionsFor(['low', 'normal', 'high', 'urgent'])} />
        </div>
        <Field label="Message"><textarea required rows={4} maxLength={4000} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></Field>
        <Notice error={mutation.error} />
        <div className="ma-actions ma-end"><ActionButton type="submit" primary disabled={mutation.busy}>Create ticket</ActionButton></div>
      </form>
    </Modal>}
    {id && <Modal title={detail.data?.ticket.value.subject || 'Support ticket'} onClose={() => { setId(''); setText(''); }} wide>
      <div className="ma-modal-form"><Load state={detail}>{({ ticket }) => <>
        <Details items={[['Company', ticket.value.company], ['Status', titleCase(ticket.value.status)], ['Priority', titleCase(ticket.value.priority)],
          ['Assignee', ticket.value.assignee || 'Unassigned']]} />
        <div className="ma-feed">{ticket.value.messages.map((message) => <div className="ma-feed-row" key={message.id}>
          <div><strong>{message.actor}</strong> <Pill value={message.type === 'note' ? 'internal note' : message.type} />
            <p className="ma-preset-text">{message.text}</p></div><time>{displayDate(message.at)}</time>
        </div>)}</div>
        {can('tickets.edit') && <form className="ma-stack" onSubmit={async (event) => {
          event.preventDefault();
          try {
            await mutation.run(`/tickets/${id}`, { method: 'PATCH', body: {
              action, expectedRevision: ticket.revision, ...(action === 'assign' ? { assigneeId } : {}),
              ...(['reply', 'note'].includes(action) ? { text } : {})
            } }, 'Ticket updated');
            setText('');
          } catch { /* Failure is displayed below. */ }
        }}>
          <Choice label="Ticket action" value={action} change={setAction} choices={optionsFor(['reply', 'note', 'assign', 'escalate', 'resolve', 'reopen'])} />
          {['reply', 'note'].includes(action) && <Field label={action === 'reply' ? 'Reply visible to workspace' : 'Internal note'}>
            <textarea required rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
          {action === 'assign' && <Choice label="Support member" value={assigneeId} change={setAssigneeId} placeholder="Unassigned"
            choices={(staff.data?.assignees || []).map((user) => ({ id: user.userId, name: user.name }))} />}
          <Notice error={mutation.error} success={mutation.success} />
          <div className="ma-actions ma-end"><ActionButton type="submit" primary disabled={mutation.busy}>Apply action</ActionButton></div>
        </form>}
      </>}</Load></div>
    </Modal>}
  </>;
}

const emptyAnnouncement = { title: '', message: '', type: 'platform', status: 'draft', companyIds: [], roles: [], expectedRevision: 0 };

export function Announcements() {
  const state = useMasterData('/announcements');
  const companies = useMasterData('/companies');
  const mutation = useMasterMutation(state.refresh);
  const [form, setForm] = useState(null);
  const [id, setId] = useState('');
  const [confirmation, setConfirmation] = useState(false);
  const edit = (row) => {
    setId(row?.recordId || '');
    setForm(Object.fromEntries(Object.entries(emptyAnnouncement).map(([key, value]) =>
      [key, key === 'expectedRevision' ? row?.revision || 0 : row?.value[key] ?? value])));
  };
  const save = async (confirm) => {
    await mutation.run(id ? `/announcements/${id}` : '/announcements', { method: id ? 'PUT' : 'POST', body: { ...form, confirm } }, 'Announcement saved');
    setForm(null);
  };
  return <>
    <PageHeading title="Announcements" detail="Publish service notices and updates to matching CRM workspaces.">
      <ActionButton primary onClick={() => edit(null)}><Plus size={15} /> New announcement</ActionButton>
    </PageHeading>
    <Load state={state}>{({ announcements }) => <Panel>
      <Table rows={announcements} rowKey={(row) => row.recordId} columns={[
        { key: 'title', label: 'Title', render: (row) => row.value.title }, { key: 'type', label: 'Type', render: (row) => titleCase(row.value.type) },
        { key: 'target', label: 'Audience', render: (row) => [row.value.companyIds.length && `${row.value.companyIds.length} companies`,
          row.value.roles.length && `${row.value.roles.length} roles`].filter(Boolean).join(' · ') || 'All workspaces' },
        { key: 'status', label: 'Status', render: (row) => <Pill value={row.value.status} /> },
        { key: 'publishedAt', label: 'Published', render: (row) => displayDate(row.value.publishedAt) },
        { key: 'actions', label: 'Actions', render: (row) => <ActionButton onClick={() => edit(row)}>Edit</ActionButton> }
      ]} emptyTitle="No announcements yet" />
    </Panel>}</Load>
    {form && !confirmation && <Modal title={id ? 'Edit announcement' : 'Create announcement'} onClose={() => setForm(null)} wide>
      <form className="ma-modal-form" onSubmit={(event) => {
        event.preventDefault();
        if (form.status === 'draft') save(false).catch(() => {}); else setConfirmation(true);
      }}>
        <Field label="Title"><input required maxLength={140} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <Field label="Message"><textarea required rows={4} maxLength={4000} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></Field>
        <div className="ma-form-grid">
          <Choice label="Type" value={form.type} change={(type) => setForm({ ...form, type })} choices={optionsFor(['platform', 'maintenance', 'feature', 'service'])} />
          <Choice label="Status" value={form.status} change={(status) => setForm({ ...form, status })} choices={optionsFor(['draft', 'published', 'archived'])} />
          {[
            ['companyIds', 'Companies', companyOptions(companies.data?.companies || [])],
            ['roles', 'Company roles', workspaceRoles.map((role) => ({ id: role, name: roleLabels[role] }))]
          ].map(([key, label, options]) => <Field key={key} label={label} hint="Leave empty to include all.">
            <select value={form[key]} multiple onChange={(e) => setForm({ ...form, [key]: [...e.target.selectedOptions].map((value) => value.value) })}>
              {options.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
          </Field>)}
        </div>
        <Notice error={mutation.error} />
        <div className="ma-actions ma-end"><ActionButton primary type="submit" disabled={mutation.busy}>{form.status === 'draft' ? 'Save draft' : 'Review audience'}</ActionButton></div>
      </form>
    </Modal>}
    {confirmation && <Modal title={form?.status === 'archived' ? 'Archive announcement' : 'Publish announcement'} onClose={() => setConfirmation(false)}>
      <div className="ma-modal-form"><p>{form?.status === 'archived' ? 'The notice will be removed from company notifications.' : 'The notice will appear in notifications for matching workspaces.'}</p>
        <strong>{form?.title}</strong><Notice error={mutation.error} />
        <div className="ma-actions ma-end"><ActionButton onClick={() => setConfirmation(false)}>Back</ActionButton>
          <ActionButton primary disabled={mutation.busy} onClick={async () => {
            try { await save(true); setConfirmation(false); } catch { /* Failure is visible in the dialog. */ }
          }}>Confirm change</ActionButton></div>
      </div>
    </Modal>}
  </>;
}

export function Audit() {
  const [params] = useSearchParams();
  const [company, setCompany] = useState(params.get('company') || '');
  const [before, setBefore] = useState(null);
  const [selected, setSelected] = useState(null);
  const companies = useMasterData('/companies');
  const state = useMasterData(`/audit?companyId=${encodeURIComponent(company)}&before=${before || ''}`);
  return <>
    <PageHeading title="Audit Logs" detail="Recorded platform actions and sensitive reads with integrity verification." />
    <Panel><div className="ma-toolbar"><Choice label="Filter by workspace" placeholder="All scopes" value={company}
      change={(value) => { setCompany(value); setBefore(null); }} choices={companyOptions(companies.data?.companies || [])} />
    {before && <ActionButton onClick={() => setBefore(null)}>Latest entries</ActionButton>}
    </div></Panel>
    <Load state={state}>{(data) => <>
      <Notice error={!data.integrityVerified ? 'One or more displayed audit entries failed integrity verification.' : ''}>
        {data.integrityVerified && 'Integrity checks passed for the displayed entries.'}
      </Notice>
      <Panel>
        <Table rows={data.entries} rowKey={(row) => row.auditId} columns={[
          { key: 'timestamp', label: 'Timestamp', render: (row) => displayDate(row.timestamp) },
          { key: 'actor', label: 'Actor', render: (row) => <>{row.actorEmail || row.actorId}<small>{roleLabels[row.actorRole] || titleCase(row.actorRole)}</small></> },
          { key: 'company', label: 'Workspace', render: (row) => row.companyId || 'Platform' },
          { key: 'action', label: 'Action' },
          { key: 'result', label: 'Result', render: (row) => <Pill value={row.result} /> },
          { key: 'requestId', label: 'Request ID', render: (row) => <button title={row.requestId} className="ma-text-link" onClick={() => setSelected(row)}>{row.requestId?.slice(0, 12) || 'Details'}</button> }
        ]} />
        {data.next && <div className="ma-toolbar ma-end"><ActionButton onClick={() => setBefore(data.next)}>Older entries</ActionButton></div>}
      </Panel>
    </>}</Load>
    {selected && <Modal title="Audit entry" onClose={() => setSelected(null)} wide><div className="ma-modal-form">
      <Details items={[['Request ID', selected.requestId], ['Action', selected.action], ['Resource', selected.resource],
        ['Result', selected.result], ['Sequence', selected.sequence]]} />
      {selected.changes && <pre className="ma-preset-text">{JSON.stringify(selected.changes, null, 2)}</pre>}
    </div></Modal>}
  </>;
}

export function Backups({ can }) {
  const state = useMasterData('/backups');
  const companies = useMasterData('/companies');
  const mutation = useMasterMutation(state.refresh);
  const [company, setCompany] = useState('');
  const [confirm, setConfirm] = useState(false);
  return <>
    <PageHeading title="Backup & Recovery" detail="Workspace record snapshots stored on the server." />
    {can('backups.execute') && <Panel title="Create workspace backup"><div className="ma-toolbar">
      <Choice label="Workspace" placeholder="Select workspace" value={company} change={setCompany} choices={companyOptions(companies.data?.companies || [])} />
      <ActionButton primary disabled={!company} onClick={() => setConfirm(true)}><DatabaseBackup size={15} /> Review backup</ActionButton>
    </div></Panel>}
    <Notice error={mutation.error} success={mutation.success} />
    <Load state={state}>{({ backups }) => <Panel title="Verified snapshot files" detail="Includes workspace records and recording metadata. Audio files require a separate storage backup.">
      <Table rows={backups} rowKey={(row) => row.id} columns={[
        { key: 'id', label: 'Snapshot' }, { key: 'sizeBytes', label: 'Bytes', render: (row) => displayNumber(row.sizeBytes) },
        { key: 'createdAt', label: 'Created', render: (row) => displayDate(row.createdAt) }
      ]} emptyTitle="No snapshots created in Master Admin" />
    </Panel>}</Load>
    <Panel title="Recovery" action={<Pill value="coming soon" />}><div className="ma-panel-body">
      <p className="ma-muted">Restore is disabled until isolated restore and backup verification infrastructure is configured.</p>
    </div></Panel>
    {confirm && <Confirm title="Create workspace snapshot" onClose={() => setConfirm(false)}
      onSubmit={(approval) => mutation.run(`/companies/${company}/backup`, { method: 'POST', body: approval }, 'Workspace snapshot saved')} />}
  </>;
}

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function ComplianceForm({ value, can, refresh }) {
  const [form, setForm] = useState(() => ({
    start: value.policy.callingHours.start || '09:30', end: value.policy.callingHours.end || '19:00',
    timezone: value.policy.callingHours.timezone || 'Asia/Kolkata', workingDays: value.policy.callingHours.workingDays || days.slice(0, 5),
    recordingEnabledByDefault: value.policy.recordingEnabledByDefault, exportsAllowed: value.policy.exportsAllowed,
    retentionDays: value.policy.retentionDays
  }));
  const [confirm, setConfirm] = useState(false);
  const mutation = useMasterMutation(refresh);
  return <Panel title="Company policy" action={<Pill value={value.platformEnforced ? 'enforced' : 'workspace defaults'} />}>
    <form className="ma-panel-body ma-stack" onSubmit={(event) => { event.preventDefault(); setConfirm(true); }}>
      <Details items={[['DNC flagged leads', value.dncContacts], ['Do Not Call', 'Always enforced'],
        ['Recording consent', 'Required under platform policy']] } />
      <div className="ma-form-grid">
        <Field label="Start"><input type="time" required value={form.start} disabled={!can('compliance.edit')} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field>
        <Field label="End"><input type="time" required value={form.end} disabled={!can('compliance.edit')} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
        <Field label="Timezone"><input required value={form.timezone} disabled={!can('compliance.edit')} onChange={(e) => setForm({ ...form, timezone: e.target.value })} /></Field>
        <Field label="Retention days"><input type="number" min={1} max={3650} required value={form.retentionDays}
          disabled={!can('compliance.edit')} onChange={(e) => setForm({ ...form, retentionDays: Number(e.target.value) })} /></Field>
      </div>
      <fieldset><legend>Working days</legend><div className="ma-actions">
        {days.map((day) => <label key={day}><input type="checkbox" checked={form.workingDays.includes(day)} disabled={!can('compliance.edit')}
          onChange={(e) => setForm({ ...form, workingDays: e.target.checked ? [...form.workingDays, day] : form.workingDays.filter((item) => item !== day) })} /> {day}</label>)}
      </div></fieldset>
      <label><input type="checkbox" checked={form.recordingEnabledByDefault} disabled={!can('compliance.edit')}
        onChange={(e) => setForm({ ...form, recordingEnabledByDefault: e.target.checked })} /> Enable recording by default with consent</label>
      <label><input type="checkbox" checked={form.exportsAllowed} disabled={!can('compliance.edit')}
        onChange={(e) => setForm({ ...form, exportsAllowed: e.target.checked })} /> Permit workspace exports</label>
      <Notice error={mutation.error} success={mutation.success} />
      {can('compliance.edit') && <div className="ma-actions"><ActionButton primary type="submit">Review policy changes</ActionButton></div>}
    </form>
    {confirm && <Confirm title="Apply compliance policy" onClose={() => setConfirm(false)}
      onSubmit={(approval) => mutation.run(`/compliance/${value.companyId}`, { method: 'PUT', body: { ...approval, ...form } }, 'Policy saved')} />}
  </Panel>;
}

export function Compliance({ can }) {
  const [company, setCompany] = useState('');
  const companies = useMasterData('/companies');
  const state = useMasterData(company ? `/compliance/${company}` : '');
  return <>
    <PageHeading title="Compliance & DNC" detail="Workspace calling hours, consent, recording and export policy." />
    <Panel><div className="ma-toolbar"><Choice label="Workspace" placeholder="Select a workspace" value={company} change={setCompany}
      choices={companyOptions(companies.data?.companies || [])} /></div></Panel>
    {!company && <Panel><Empty icon={ShieldCheck} title="Select a workspace to review its policy" /></Panel>}
    <Load state={state}>{(data) => <ComplianceForm key={data.companyId} value={data} can={can} refresh={state.refresh} />}</Load>
  </>;
}

function FeatureForm({ scope, rule, features, can, refresh }) {
  const [flags, setFlags] = useState(rule?.value || {});
  const [confirm, setConfirm] = useState(false);
  const mutation = useMasterMutation(refresh);
  return <Panel title="Feature access" detail="A disabled rule takes precedence at any applicable scope.">
    <div className="ma-panel-body ma-stack">
      <div className="ma-form-grid">{Object.entries(features).map(([key, label]) => <Choice key={key} label={label}
        value={flags[key] === undefined ? '' : String(flags[key])} placeholder="Inherit" disabled={!can('features.edit')}
        choices={[{ id: 'true', name: 'Enabled' }, { id: 'false', name: 'Disabled' }]} change={(value) => {
          const next = { ...flags };
          if (value === '') delete next[key]; else next[key] = value === 'true';
          setFlags(next);
        }} />)}</div>
      <Notice error={mutation.error} success={mutation.success} />
      {can('features.edit') && <div className="ma-actions"><ActionButton primary onClick={() => setConfirm(true)}>Review feature changes</ActionButton></div>}
    </div>
    {confirm && <Confirm title="Save feature rules" description={`Apply the selected rules to ${scope}.`} onClose={() => setConfirm(false)}
      onSubmit={(approval) => mutation.run(`/features/${encodeURIComponent(scope)}`, { method: 'PUT',
        body: { ...approval, flags, expectedRevision: rule?.revision || 0 } }, 'Feature access updated')} />}
  </Panel>;
}

export function Features({ can }) {
  const [params, setParams] = useSearchParams();
  const scope = params.get('scope') || 'platform';
  const state = useMasterData('/features');
  const companies = useMasterData('/companies');
  return <>
    <PageHeading title="Feature Management" detail="Set backend feature access at platform, workspace and company role scope." />
    <Load state={state}>{({ features, rules, roles }) => <>
      <Panel><div className="ma-toolbar">
        <Choice label="Scope" value={scope} change={(value) => setParams({ scope: value })} choices={[
          { id: 'platform', name: 'Platform' }, ...(companies.data?.companies || []).map((row) => ({ id: `company:${row.companyId}`, name: `Company · ${row.name}` })),
          ...roles.map((role) => ({ id: `role:${role}`, name: `Role · ${roleLabels[role]}` }))
        ]} />
      </div></Panel>
      <FeatureForm key={scope} scope={scope} features={features} rule={rules.find((row) => row.recordId === scope)} can={can} refresh={state.refresh} />
    </>}</Load>
  </>;
}

function PlatformSettingsForm({ data, refresh, refreshSession }) {
  const settings = Object.fromEntries(Object.entries(data.settings)
    .filter(([key]) => !['featureDefaults', 'defaultPlanId', 'onboardingPolicy', 'approvalRequired'].includes(key)));
  const [form, setForm] = useState(settings);
  const [confirm, setConfirm] = useState(false);
  const mutation = useMasterMutation(() => { refresh(); refreshSession(); });
  const set = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  const save = (approval = {}) => mutation.run('/settings', { method: 'PUT',
    body: { ...form, ...approval, expectedRevision: data.revision } }, 'Platform settings saved');
  return <Panel title="Platform configuration">
    <form className="ma-panel-body ma-stack" onSubmit={(event) => {
      event.preventDefault();
      if (form.maintenanceMode !== settings.maintenanceMode || form.security.supportAccessEnabled !== settings.security.supportAccessEnabled
        || form.selfServiceEnabled !== settings.selfServiceEnabled
        || form.inviteOnly !== settings.inviteOnly) setConfirm(true);
      else save().catch(() => {});
    }}>
      <div className="ma-form-grid">
        <Field label="Platform name"><input required maxLength={80} value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Logo URL"><input type="url" value={form.logoUrl} onChange={(e) => set('logoUrl', e.target.value)} /></Field>
        <Field label="Default currency"><input required pattern="[A-Z]{3}" maxLength={3} value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} /></Field>
        <Field label="Default timezone"><input required value={form.timezone} onChange={(e) => set('timezone', e.target.value)} /></Field>
        <Field label="Maximum companies per account"><input type="number" min={1} max={100} required value={form.maxCompaniesPerAccount}
          onChange={(e) => set('maxCompaniesPerAccount', Number(e.target.value))} /></Field>
        <Field label="Welcome template"><textarea required rows={2} maxLength={400} value={form.notificationTemplates.welcome}
          onChange={(e) => set('notificationTemplates', { welcome: e.target.value })} /></Field>
        <Field label="Maintenance message"><textarea rows={2} maxLength={500} value={form.maintenanceMessage} onChange={(e) => set('maintenanceMessage', e.target.value)} /></Field>
      </div>
      <label><input type="checkbox" checked={form.selfServiceEnabled} onChange={(e) => set('selfServiceEnabled', e.target.checked)} /> Allow customer accounts to create workspaces</label>
      <label><input type="checkbox" checked={form.inviteOnly} onChange={(e) => set('inviteOnly', e.target.checked)} /> Require an invitation to register an account</label>
      <label><input type="checkbox" checked={form.security.supportAccessEnabled} onChange={(e) => set('security', { supportAccessEnabled: e.target.checked })} /> Allow scoped workspace support sessions</label>
      <label><input type="checkbox" checked={form.maintenanceMode} onChange={(e) => set('maintenanceMode', e.target.checked)} /> Enable platform maintenance mode</label>
      <Notice error={mutation.error} success={mutation.success} />
      <div className="ma-actions"><ActionButton primary type="submit" disabled={mutation.busy}>Save settings</ActionButton></div>
    </form>
    {confirm && <Confirm title="Apply platform settings" description="Maintenance mode blocks workspace access and new campaign dispatch."
      onClose={() => setConfirm(false)} onSubmit={save} />}
  </Panel>;
}

export function PlatformSettings({ refreshSession }) {
  const state = useMasterData('/settings');
  return <>
    <PageHeading title="Platform Settings" detail="Platform identity, onboarding defaults, maintenance and support policy." />
    <Load state={state}>{(data) => <PlatformSettingsForm data={data} refresh={state.refresh} refreshSession={refreshSession} />}</Load>
  </>;
}
