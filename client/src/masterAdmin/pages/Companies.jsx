import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, Headphones, Plus, UserPlus } from 'lucide-react';
import { displayDate, displayNumber, roleLabels, titleCase, useMasterData, workspaceRoles } from '../api.js';
import { ActionButton, Confirm, Field, Load, Modal, Notice, PageHeading, Panel, Pill, SearchField,
  Table, TextLink, masterPath, useMasterMutation } from '../ui.jsx';

const match = (query, ...values) => values.some((value) => String(value || '').toLowerCase().includes(query.trim().toLowerCase()));
const companyLink = (company) => masterPath(`companies/${company.companyId}`);

export function Companies({ can }) {
  const state = useMasterData('/companies');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  return <>
    <PageHeading title="Companies & Workspaces" detail="Company ownership, usage and lifecycle.">
      {can('companies.create') && <Link to={masterPath('onboarding')} className="ma-button ma-primary"><Plus size={16} /> Add company</Link>}
    </PageHeading>
    <Load state={state}>{({ companies }) => <Panel>
      <div className="ma-toolbar"><SearchField label="Find a company" value={query} change={setQuery} />
        <select aria-label="Filter company status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>{['active', 'pending_approval', 'provisioning', 'awaiting_owner', 'suspended', 'archived'].map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
        </select>
      </div>
      <Table caption="Company directory" rows={companies.filter((company) => (!status || company.status === status)
        && match(query, company.name, company.industry, company.owner, company.companyId))}
      rowKey={(row) => row.companyId} columns={[
        { key: 'name', label: 'Company', render: (row) => <><TextLink to={companyLink(row)}>{row.name}</TextLink><small>{row.companyId}</small></> },
        { key: 'industry', label: 'Industry', render: (row) => row.industry || '—' },
        { key: 'owner', label: 'Owner', render: (row) => row.owner || '—' },
        { key: 'users', label: 'Users' }, { key: 'agents', label: 'Agents' },
        { key: 'callMinutes', label: 'Usage', render: (row) => `${displayNumber(row.callMinutes)} min` },
        { key: 'createdAt', label: 'Created', render: (row) => displayDate(row.createdAt) },
        { key: 'status', label: 'Status', render: (row) => <Pill value={row.status} /> }
      ]} emptyDetail="Try a different name, industry or status." />
    </Panel>}</Load>
  </>;
}

export function Details({ items }) {
  return <dl className="ma-detail-list">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>;
}

export function Choice({ label, value, change, choices, placeholder, ...props }) {
  return <Field label={label}><select value={value} onChange={(event) => change(event.target.value)} {...props}>
    {placeholder && <option value="">{placeholder}</option>}
    {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
  </select></Field>;
}

export function InviteLink({ invite, onClose }) {
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}/accept-invite#${invite.token}`;
  return <Modal title="Account invitation" onClose={onClose}><div className="ma-modal-form">
    <p className="ma-muted">Share this link with the intended recipient. It can be used once and expires {displayDate(invite.expiresAt)}.</p>
    <Field label="Invitation link"><input readOnly value={link} onFocus={(event) => event.target.select()} /></Field>
    <div className="ma-actions ma-end"><ActionButton onClick={onClose}>Close</ActionButton>
      <ActionButton primary onClick={async () => {
        try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setCopied(false); }
      }}>{copied ? 'Copied' : 'Copy link'}</ActionButton></div>
  </div></Modal>;
}

const steps = ['Company', 'Owner', 'Services', 'AI agent', 'Phone', 'Review'];
const languages = [{ id: 'hinglish', name: 'Hinglish' }, { id: 'en-IN', name: 'English' }, { id: 'hi-IN', name: 'Hindi' }];
const lines = (value) => value.split('\n').map((item) => item.trim()).filter(Boolean);

export function Onboarding() {
  const options = useMasterData('/onboarding/options');
  const navigate = useNavigate();
  const [stage, setStage] = useState(0);
  const [invite, setInvite] = useState(null);
  const [created, setCreated] = useState(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    name: '', industry: '', timezone: '', description: '', ownerName: '', ownerEmail: '',
    services: '', objectives: '', agentName: '', language: 'hinglish', numberId: ''
  });
  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  const mutation = useMasterMutation();
  return <>
    <PageHeading title="Client Onboarding" detail="Initialize a workspace, assign an owner and prepare the first agent draft." />
    <Load state={options}>{(data) => {
      const timezone = form.timezone || data.timezone;
      return <Panel>
        <div className="ma-steps" aria-label="Onboarding progress">{steps.map((label, index) => <span key={label}
          aria-current={stage === index ? 'step' : undefined}>{index < stage && <Check size={14} />}{label}</span>)}</div>
        <form onSubmit={async (event) => {
          event.preventDefault();
          if (stage < steps.length - 1) { setStage(stage + 1); return; }
          try {
            const result = await mutation.run('/companies', { method: 'POST', body: {
              requestId, name: form.name, owner: { name: form.ownerName, email: form.ownerEmail },
              profile: { industry: form.industry, description: form.description, timezone, services: lines(form.services).map((name) => ({ name, status: 'proposed' })),
                objectives: lines(form.objectives), preferredLanguage: form.language },
              agentName: form.agentName, numberId: form.numberId || undefined, confirm: true
            } }, 'Workspace initialized');
            setCreated(result.company);
            if (result.invitation) setInvite(result.invitation);
            else navigate(companyLink(result.company));
          } catch { /* Error is displayed below the form. */ }
        }}>
          <div className="ma-step-body">
            {stage === 0 && <div className="ma-form-grid">
              <Field label="Company name"><input required maxLength={100} value={form.name} onChange={(e) => set('name')(e.target.value)} /></Field>
              <Field label="Industry"><input required list="ma-industries" value={form.industry} onChange={(e) => set('industry')(e.target.value)} />
                <datalist id="ma-industries">{data.industries.map((item) => <option key={item} value={item} />)}</datalist></Field>
              <Field label="Timezone" hint="Use an IANA timezone such as Asia/Kolkata."><input required value={timezone} onChange={(e) => set('timezone')(e.target.value)} /></Field>
              <Field label="Company description"><textarea required maxLength={1500} rows={3} value={form.description} onChange={(e) => set('description')(e.target.value)} /></Field>
            </div>}
            {stage === 1 && <div className="ma-form-grid">
              <Field label="Owner name"><input required value={form.ownerName} onChange={(e) => set('ownerName')(e.target.value)} /></Field>
              <Field label="Owner email" hint="An existing company account can be assigned. New accounts receive an invitation link.">
                <input required type="email" value={form.ownerEmail} onChange={(e) => set('ownerEmail')(e.target.value)} /></Field>
            </div>}
            {stage === 2 && <div className="ma-form-grid">
              <Field label="Proposed services" hint="One per line. A workspace manager can confirm them in the CRM."><textarea rows={5} value={form.services} onChange={(e) => set('services')(e.target.value)} /></Field>
              <Field label="Business objectives" hint="One per line"><textarea rows={5} value={form.objectives} onChange={(e) => set('objectives')(e.target.value)} /></Field>
            </div>}
            {stage === 3 && <div className="ma-form-grid">
              <Field label="Assistant name"><input required value={form.agentName} onChange={(e) => set('agentName')(e.target.value)} /></Field>
              <Choice label="Language" value={form.language} change={set('language')} choices={languages} />
            </div>}
            {stage === 4 && <div className="ma-stack">
              <Choice label="Inventory number" placeholder="Configure later" value={form.numberId} change={set('numberId')}
                choices={data.numbers.map((number) => ({ id: number.id, name: `${number.number} · ${number.provider}` }))} />
              <Notice>Inventory assignment reserves a number for the company. Provider routing is configured separately.</Notice>
            </div>}
            {stage === 5 && <div className="ma-stack">
              <Details items={[[ 'Company', form.name], ['Industry', form.industry], ['Owner', form.ownerEmail],
                ['Agent', form.agentName], ['Language', languages.find((item) => item.id === form.language)?.name],
                ['Proposed services', lines(form.services).length], ['Number', form.numberId || 'Configure later']]} />
              <Notice>Initialization creates the CRM workspace and a local script draft. Live publication requires a separate review.</Notice>
            </div>}
            <Notice error={mutation.error} success={mutation.success} />
          </div>
          <div className="ma-toolbar ma-end">
            {stage > 0 && <ActionButton onClick={() => { if (mutation.error) setRequestId(crypto.randomUUID()); setStage(stage - 1); }} disabled={mutation.busy || Boolean(created)}>Back</ActionButton>}
            <ActionButton type="submit" primary disabled={mutation.busy || Boolean(created)}>
              {mutation.busy ? 'Initializing…' : stage < steps.length - 1 ? 'Continue' : 'Initialize workspace'}
            </ActionButton>
          </div>
        </form>
      </Panel>;
    }}</Load>
    {invite && <InviteLink invite={invite} onClose={() => { setInvite(null); navigate(companyLink(created)); }} />}
  </>;
}

const allTabs = [
  ['overview', 'Overview'], ['profile', 'Profile'], ['team', 'Team', 'users.view'], ['agents', 'Agents'],
  ['numbers', 'Numbers', 'numbers.view'], ['usage', 'Usage', 'usage.view'], ['campaigns', 'Campaigns'],
  ['integrations', 'Integrations'], ['support', 'Support', 'tickets.view'], ['audit', 'Audit History', 'audit.view']
];

function CompanyEditor({ company, close, mutation }) {
  const [form, setForm] = useState({ name: company.name, agentName: company.agentName, profile: company.profile });
  const edit = (key, value) => setForm((previous) => ({ ...previous, profile: { ...previous.profile, [key]: value } }));
  return <Modal title="Edit company profile" onClose={close} wide><form className="ma-modal-form" onSubmit={async (event) => {
    event.preventDefault();
    const { services, objectives, ...profile } = form.profile;
    try { await mutation.run(`/companies/${company.companyId}`, { method: 'PATCH', body: { ...form, profile } }, 'Company profile saved'); close(); }
    catch { /* Error is displayed in the dialog. */ }
  }}>
    <div className="ma-form-grid">
      <Field label="Company name"><input required value={form.name} onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))} /></Field>
      <Field label="Agent name"><input required value={form.agentName} onChange={(e) => setForm((prev) => ({ ...prev, agentName: e.target.value }))} /></Field>
      <Field label="Industry"><input required value={form.profile.industry} onChange={(e) => edit('industry', e.target.value)} /></Field>
      <Field label="Timezone"><input required value={form.profile.timezone} onChange={(e) => edit('timezone', e.target.value)} /></Field>
      <Choice label="Language" value={form.profile.preferredLanguage} change={(value) => edit('preferredLanguage', value)} choices={languages} />
      <Field label="Logo URL"><input type="url" value={form.profile.logoUrl} onChange={(e) => edit('logoUrl', e.target.value)} /></Field>
      <div className="ma-span"><Field label="Company description"><textarea rows={3} value={form.profile.description} onChange={(e) => edit('description', e.target.value)} /></Field></div>
    </div>
    <Notice error={mutation.error} />
    <div className="ma-actions ma-end"><ActionButton onClick={close}>Cancel</ActionButton><ActionButton primary type="submit" disabled={mutation.busy}>Save profile</ActionButton></div>
  </form></Modal>;
}

export function CompanyDetail({ can }) {
  const { companyId } = useParams();
  const state = useMasterData(`/companies/${encodeURIComponent(companyId)}`);
  const mutation = useMasterMutation(state.refresh);
  const [params, setParams] = useSearchParams();
  const [action, setAction] = useState('');
  const [edit, setEdit] = useState(false);
  const navigate = useNavigate();
  const tabs = allTabs.filter(([, , permission]) => !permission || can(permission));
  const tab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'overview';
  return <Load state={state}>{({ company }) => <>
    <Link className="ma-text-link" to={masterPath('companies')}><ArrowLeft size={15} /> Companies</Link>
    <PageHeading title={company.name} detail={company.companyId}>
      <Pill value={company.status} />
      {can('support.execute') && <ActionButton onClick={() => setAction('support')}><Headphones size={15} /> Support mode</ActionButton>}
      {can('companies.edit') && company.status !== 'archived' && <ActionButton onClick={() => setEdit(true)}>Edit profile</ActionButton>}
      {can('companies.archive') && !company.isHistoricalArchive && company.status === 'active' && <ActionButton onClick={() => setAction('suspended')}>Suspend</ActionButton>}
      {can('companies.archive') && !company.isHistoricalArchive && ['suspended', 'archived', 'pending_approval'].includes(company.status) && <ActionButton primary={company.status === 'pending_approval'} onClick={() => setAction('active')}>{company.status === 'pending_approval' ? 'Approve workspace' : 'Reactivate'}</ActionButton>}
      {can('companies.archive') && company.status === 'suspended' && <ActionButton danger onClick={() => setAction('archived')}>Archive</ActionButton>}
    </PageHeading>
    <div className="ma-tabs" role="group" aria-label="Company details">{tabs.map(([key, label]) => <button type="button" key={key}
      aria-pressed={tab === key} onClick={() => setParams({ tab: key })}>{label}</button>)}</div>
    {!action && !edit && <Notice error={mutation.error} success={mutation.success} />}
    {tab === 'overview' && <Panel title="Workspace overview"><div className="ma-panel-body ma-stack">
      <Details items={[['Industry', company.industry || '—'], ['Owner', company.owner || '—'],
        ['Users', company.users], ['Agents', company.agents.length], ['Calls', displayNumber(company.calls)],
        ['Measured minutes', displayNumber(company.callMinutes)], ['Active campaigns', company.activeCampaigns],
        ['Created', displayDate(company.createdAt)]]} />
      <Notice>{company.readiness?.complete ? 'The company profile is complete.' : (company.readiness?.missing || []).join(' · ') || 'Company setup is incomplete.'}</Notice>
    </div></Panel>}
    {tab === 'profile' && <Panel title="Company profile"><div className="ma-panel-body ma-stack">
      <p>{company.profile.description || 'No business description saved.'}</p>
      <Details items={[['Industry', company.profile.industry || '—'], ['Timezone', company.profile.timezone],
        ['Preferred language', company.profile.preferredLanguage], ['Assistant', company.agentName]]} />
      <strong>Service catalog</strong><ul>{company.profile.services.map((item, index) => <li key={index}>{typeof item === 'string' ? item : `${item.name} · ${titleCase(item.status || 'proposed')}`}</li>)}</ul>
    </div></Panel>}
    {tab === 'team' && <Panel title="Company team" action={<TextLink to={masterPath(`users?company=${companyId}`)}>Assign access</TextLink>}>
      <Table rows={company.team || []} rowKey={(row) => row.userId} columns={[
        { key: 'name', label: 'User', render: (row) => <><strong>{row.name}</strong><small>{row.email}</small></> },
        { key: 'role', label: 'Role', render: (row) => roleLabels[row.role] },
        { key: 'status', label: 'Account status', render: (row) => <Pill value={row.status} /> }
      ]} />
    </Panel>}
    {tab === 'agents' && <Panel title="Workspace agents" action={<TextLink to={masterPath(`agents?company=${companyId}`)}>Open registry</TextLink>}>
      <Table rows={company.agents} rowKey={(row) => row.agentId} columns={[{ key: 'name', label: 'Agent' }, { key: 'language', label: 'Language' },
        { key: 'voice', label: 'Voice' }, { key: 'active', label: 'Status', render: (row) => <Pill value={row.active ? 'active' : 'inactive'} /> }]} />
    </Panel>}
    {tab === 'numbers' && <Panel title="Phone routing" action={<TextLink to={masterPath(`numbers?company=${companyId}`)}>Number inventory</TextLink>}>
      <div className="ma-panel-body"><Details items={[['Shared line', company.isLive ? 'Assigned workspace' : 'Assigned to another workspace'],
        ['Dedicated configuration', company.provider.dedicatedConfigured ? 'Profile configured' : 'Unconfigured']]} /></div>
    </Panel>}
    {tab === 'usage' && <Panel title="Workspace usage" action={<TextLink to={masterPath(`usage?company=${companyId}`)}>Usage ledger</TextLink>}>
      <div className="ma-panel-body"><Details items={[['Recorded calls', company.calls], ['Measured call minutes', company.callMinutes], ['Agents', company.agents.length], ['Members', company.users]]} /></div>
    </Panel>}
    {tab === 'campaigns' && <Panel title="Company campaigns" action={<TextLink to={masterPath(`campaigns?company=${companyId}`)}>Open monitor</TextLink>}>
      <Table rows={company.campaigns} rowKey={(row) => row.campaignId} columns={[{ key: 'name', label: 'Campaign' }, { key: 'agent', label: 'Agent' },
        { key: 'completed', label: 'Completed' }, { key: 'status', label: 'Status', render: (row) => <Pill value={row.isArchived ? 'archived' : row.status} /> }]} />
    </Panel>}
    {tab === 'integrations' && <Panel title="Voice provider" action={<TextLink to={masterPath('providers')}>Providers</TextLink>}>
      <div className="ma-panel-body"><Details items={[['Provider', company.provider.type], ['Shared-line owner', company.provider.sharedLineOwner ? 'Yes' : 'No'],
        ['Dedicated routing', company.provider.dedicatedConfigured ? 'Provider integration required' : 'Unconfigured']]} /></div>
    </Panel>}
    {tab === 'support' && <Panel title="Support tickets" action={<TextLink to={masterPath(`tickets?company=${companyId}`)}>Company tickets</TextLink>}>
      <div className="ma-panel-body"><ActionButton onClick={() => setAction('support')}>Open support mode</ActionButton></div>
    </Panel>}
    {tab === 'audit' && <Panel title="Company audit history" action={<TextLink to={masterPath(`audit?company=${companyId}`)}>Open audit log</TextLink>}>
      <div className="ma-panel-body"><p className="ma-muted">View recorded platform actions for this workspace.</p></div>
    </Panel>}
    {edit && <CompanyEditor company={company} close={() => setEdit(false)} mutation={mutation} />}
    {action && <Confirm title={action === 'support' ? 'Open workspace support mode'
      : `${{ archived: 'Archive', suspended: 'Suspend', active: company.status === 'pending_approval' ? 'Approve' : 'Reactivate' }[action]} ${company.name}`}
    description={action === 'support' ? 'A read-only support session expires after 10 minutes.' : action === 'suspended' ? 'Workspace access and queued dialing stop. Any calls already connected can finish.' : action === 'active' && company.status === 'pending_approval' ? 'Approve the workspace and allow its owner to open the CRM.' : undefined}
    onClose={() => setAction('')} danger={['suspended', 'archived'].includes(action)} onSubmit={async (confirmation) => {
      if (action === 'support') {
        const result = await mutation.run('/support-sessions', { method: 'POST', body: { companyId, reason: confirmation.reason } }, 'Support session opened');
        navigate(masterPath(`support-mode/${result.session.id}`));
      } else await mutation.run(`/companies/${companyId}/status`, { method: 'POST', body: { ...confirmation, status: action } }, 'Workspace status updated');
    }} />}
  </>}</Load>;
}

export function SupportSession() {
  const { id } = useParams();
  const state = useMasterData(`/support-sessions/${id}`, { interval: 25_000 });
  const navigate = useNavigate();
  const mutation = useMasterMutation();
  return <>
    <PageHeading title="Workspace Support" detail="Scoped read-only access">
      <ActionButton onClick={async () => {
        try {
          await mutation.run(`/support-sessions/${id}/exit`, { method: 'POST' });
          navigate(masterPath(state.data?.companyId ? `companies/${state.data.companyId}` : 'companies'));
        } catch { /* Failure appears below. */ }
      }}>Exit support mode</ActionButton>
    </PageHeading>
    <Notice error={mutation.error} />
    <Load state={state}>{(data) => <Panel title={data.company} detail={`Support mode expires ${displayDate(data.expiresAt)}`} action={<Pill value="Support mode" tone="amber" />}>
      <div className="ma-panel-body ma-stack"><p>{data.reason}</p>
        <Details items={[['Workspace status', titleCase(data.status)], ['Users', data.counts.users], ['Agents', data.counts.agents], ['Campaigns', data.counts.campaigns],
          ['Profile complete', data.readiness.complete ? 'Yes' : 'No']]} /></div>
    </Panel>}</Load>
  </>;
}

export function UsersPage({ can, user: current }) {
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') || '');
  const [target, setTarget] = useState(null);
  const [action, setAction] = useState('');
  const [invite, setInvite] = useState(null);
  const [form, setForm] = useState({ name: '', email: '', companyId: params.get('company') || '', role: 'viewer', platformRole: '', reason: '' });
  const users = useMasterData('/users');
  const companies = useMasterData('/companies');
  const mutation = useMasterMutation(users.refresh);
  const field = (key) => (value) => setForm((previous) => ({ ...previous, [key]: value }));
  const open = (value, row = null) => { setTarget(row); field('name')(row?.name || ''); setAction(value); };
  const close = () => setAction('');
  const available = (companies.data?.companies || []).filter((company) => company.status !== 'archived');
  const userPath = target ? `/users/${target.userId}` : '';
  return <>
    <PageHeading title="Users & Teams" detail="Account status, company membership and platform roles.">
      {can('users.create') && <ActionButton primary onClick={() => open('invite')}><UserPlus size={15} /> Invite user</ActionButton>}
    </PageHeading>
    {!action && <Notice error={mutation.error} success={mutation.success} />}
    <Load state={users}>{({ users: rows }) => <Panel>
      <div className="ma-toolbar"><SearchField value={query} change={setQuery} label="Search users" /></div>
      <Table rowKey={(row) => row.userId} rows={rows.filter((row) => match(query, row.name, row.email, row.platformRole))}
        caption="User directory" columns={[
          { key: 'name', label: 'User', render: (row) => <><strong>{row.name}</strong><small>{row.email}</small></> },
          { key: 'role', label: 'Account access', render: (row) => roleLabels[row.platformRole] || (row.role === 'admin' ? 'CRM administrator' : 'Company member') },
          { key: 'companies', label: 'Companies', render: (row) => row.companyAccess.map((id) =>
            available.find((company) => company.companyId === id)?.name || id).join(', ') || '—' },
          { key: 'status', label: 'Status', render: (row) => <Pill value={row.status} /> },
          { key: 'activity', label: 'Last sign-in', render: (row) => displayDate(row.lastLoginAt) },
          { key: 'actions', label: 'Actions', render: (row) => row.platformRole === 'master_admin' || row.userId === current.userId
            ? 'Protected' : <div className="ma-actions">
              {can('users.edit') && <ActionButton onClick={() => open('edit', row)}>Edit</ActionButton>}
              {can('roles.edit') && row.role !== 'admin' && <ActionButton onClick={() => open('assign', row)}>Access</ActionButton>}
              {can('users.execute') && <ActionButton onClick={() => open('sessions', row)}>Sessions</ActionButton>}
            </div> }
        ]} emptyDetail="Try a different name or email." />
    </Panel>}</Load>
    {['invite', 'edit', 'assign', 'sessions'].includes(action) && <Modal title={({ invite: 'Invite a user', edit: 'Edit user', assign: 'Manage access', sessions: 'Account and sessions' })[action]} onClose={close}>
      <form className="ma-modal-form" onSubmit={async (event) => {
        event.preventDefault();
        try {
          if (action === 'invite') {
            const result = await mutation.run('/users/invite', { method: 'POST', body: {
              name: form.name, email: form.email, companyId: form.companyId || undefined, role: form.companyId ? form.role : undefined,
              platformRole: form.platformRole, confirm: true, reason: form.reason
            } }, 'Invitation created');
            setInvite(result.invitation);
          } else if (action === 'edit') await mutation.run(userPath, { method: 'PATCH', body: { name: form.name } }, 'User updated');
          else if (action === 'assign') {
            const path = form.companyId ? `${userPath}/company` : `${userPath}/platform-role`;
            const access = form.companyId ? { companyId: form.companyId, role: form.role || null } : { role: form.platformRole };
            await mutation.run(path, { method: 'PUT', body: { ...access, confirm: true, reason: form.reason } }, 'Access updated. Existing sessions revoked.');
          } else return;
          close();
        } catch { /* Failure appears inside the dialog. */ }
      }}>
        {['invite', 'edit'].includes(action) && <Field label="Name"><input required value={form.name} onChange={(e) => field('name')(e.target.value)} /></Field>}
        {action === 'invite' && <Field label="Email"><input type="email" required value={form.email} onChange={(e) => field('email')(e.target.value)} /></Field>}
        {['invite', 'assign'].includes(action) && <>
          <Choice label="Company" placeholder="No company selected" value={form.companyId} change={field('companyId')}
            choices={available.map((company) => ({ id: company.companyId, name: company.name }))} />
          {form.companyId && <Choice label="Company role" placeholder={action === 'assign' ? 'Remove company access' : undefined} value={form.role}
            change={field('role')} choices={workspaceRoles.map((id) => ({ id, name: roleLabels[id] }))} />}
          {(!form.companyId || action === 'invite') && <Choice label="Platform role" placeholder="No platform role" value={form.platformRole}
            change={field('platformRole')} choices={[{ id: 'platform_support', name: 'Platform Support' }]} />}
          <Field label="Reason"><textarea required minLength={8} rows={2} value={form.reason} onChange={(e) => field('reason')(e.target.value)} /></Field>
        </>}
        {action === 'sessions' && <div className="ma-actions">
          {target.status === 'invited' ? <ActionButton onClick={() => setAction('reissue_invite')}>Reissue invitation</ActionButton>
            : <ActionButton danger={target.status !== 'suspended'} onClick={() => setAction(target.status === 'suspended' ? 'reactivate' : 'suspend')}>
              {target.status === 'suspended' ? 'Reactivate' : 'Suspend account'}
            </ActionButton>}
          <ActionButton onClick={() => setAction('revoke_sessions')}>Revoke all sessions</ActionButton>
        </div>}
        <Notice error={mutation.error} />
        <div className="ma-actions ma-end"><ActionButton onClick={close}>Close</ActionButton>
          {action !== 'sessions' && <ActionButton type="submit" primary disabled={mutation.busy}>{action === 'invite' ? 'Create invitation' : 'Save'}</ActionButton>}
        </div>
      </form>
    </Modal>}
    {['reissue_invite', 'reactivate', 'suspend', 'revoke_sessions'].includes(action) && <Confirm title={titleCase(action)} onClose={close}
      danger={action === 'suspend'} onSubmit={async (confirmation) => {
        const result = await mutation.run(`${userPath}/status`, { method: 'POST', body: { ...confirmation, action } }, 'Account updated');
        if (result.invitation) setInvite(result.invitation);
      }} />}
    {invite && <InviteLink invite={invite} onClose={() => setInvite(null)} />}
  </>;
}

export function Roles({ can }) {
  const state = useMasterData('/roles');
  return <>
    <PageHeading title="Roles & Permissions" detail="Platform access and workspace permissions are enforced by the API.">
      {can('roles.edit') && <Link className="ma-button ma-primary" to={masterPath('users')}>Manage assignments</Link>}
    </PageHeading>
    <Load state={state}>{({ platform, tenant }) => <>
      <Panel title="Platform permission matrix">
        <Table rows={[...new Set(Object.values(platform).flat())].map((permission) => ({ permission }))} rowKey={(row) => row.permission}
          columns={[{ key: 'permission', label: 'Permission', render: (row) => titleCase(row.permission.replace('.', ' ')) },
            ...Object.entries(platform).map(([role, rights]) => ({ key: role, label: roleLabels[role],
              render: (row) => rights.includes(row.permission) ? 'Allowed' : '—' }))]} pageSize={30} />
      </Panel>
      <Panel title="Workspace role capabilities">
        <Table rows={Object.entries(tenant).map(([role, rights]) => ({ role, rights }))} rowKey={(row) => row.role}
          columns={[{ key: 'role', label: 'Role', render: (row) => roleLabels[row.role] },
            ...['view', 'create', 'edit', 'archive', 'export', 'execute', 'manage_team'].map((key) => ({
              key, label: titleCase(key), render: (row) => row.rights.includes(key) ? 'Allowed' : '—'
            }))]} />
      </Panel>
    </>}</Load>
  </>;
}
