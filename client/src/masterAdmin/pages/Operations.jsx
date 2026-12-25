import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Phone, Plus, RefreshCw } from 'lucide-react';
import { displayDate, displayNumber, titleCase, useMasterData } from '../api.js';
import { ActionButton, Confirm, Field, Load, Modal, Notice, PageHeading, Panel, Pill, SearchField, Table, useMasterMutation } from '../ui.jsx';
import { Choice, Details } from './Companies.jsx';
import { Metric } from './Overview.jsx';

export function LiveCalls() {
  const state = useMasterData('/calls/live', { interval: 12_000 });
  const [direction, setDirection] = useState('');
  return <>
    <PageHeading title="Live Call Monitor" detail="Provider call states recorded by the platform.">
      <ActionButton onClick={state.refresh}><RefreshCw size={15} /> Refresh</ActionButton>
    </PageHeading>
    <Load state={state}>{(data) => <>
      <div className="ma-metrics">
        <Metric label="Open attempts" value={displayNumber(data.calls.length)} Icon={Phone} />
        <Metric label="Connected or active" value={displayNumber(data.calls.filter((call) => ['connected', 'active'].includes(call.status)).length)} />
      </div>
      <Panel title="Recent open calls" detail={`Last observed ${displayDate(data.observedAt)}`}>
        <div className="ma-toolbar"><select aria-label="Filter call direction" value={direction} onChange={(e) => setDirection(e.target.value)}>
          <option value="">All directions</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option>
        </select></div>
        <Table caption="Open phone calls" rows={data.calls.filter((call) => !direction || call.direction === direction)}
          rowKey={(row) => `${row.companyId}/${row.id}`} columns={[
            { key: 'company', label: 'Company' }, { key: 'agent', label: 'Agent', render: (row) => row.agent || '—' },
            { key: 'direction', label: 'Direction', render: (row) => titleCase(row.direction) },
            { key: 'status', label: 'Status', render: (row) => <Pill value={row.status} /> },
            { key: 'durationSeconds', label: 'Recorded duration', render: (row) => `${displayNumber(row.durationSeconds)} s` },
            { key: 'provider', label: 'Provider' }, { key: 'startedAt', label: 'Started', render: (row) => displayDate(row.startedAt) }
          ]} emptyTitle="No open phone calls reported" emptyDetail="The monitor refreshes every 12 seconds while this tab is visible." />
      </Panel>
    </>}</Load>
  </>;
}

export function AgentRegistry({ can }) {
  const [params] = useSearchParams();
  const [company, setCompany] = useState(params.get('company') || '');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [versionId, setVersionId] = useState('');
  const [testPrompt, setTestPrompt] = useState('');
  const [testReply, setTestReply] = useState('');
  const [confirm, setConfirm] = useState('');
  const [preview, setPreview] = useState(false);
  const state = useMasterData('/agents');
  const versionPath = selected ? `/companies/${selected.companyId}/agents/${selected.agentId}/versions` : '';
  const versions = useMasterData(versionPath);
  const chosen = versions.data?.versions.find((item) => item.versionId === versionId);
  const script = useMasterData(preview && chosen && can('agents.publish') ? `${versionPath}/${versionId}` : '');
  const mutation = useMasterMutation(() => { state.refresh(); versions.refresh(); });
  return <>
    <PageHeading title="AI Agents" detail="Workspace agents, versions and verified calling readiness." />
    <Load state={state}>{({ agents }) => <Panel>
      <div className="ma-toolbar">
        <SearchField value={query} change={setQuery} label="Find an agent" />
        <select aria-label="Agent workspace" value={company} onChange={(e) => setCompany(e.target.value)}>
          <option value="">All companies</option>{[...new Map(agents.map((row) => [row.companyId, row.company]))].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <Table caption="Agent registry" rows={agents.filter((row) => (!company || row.companyId === company)
        && `${row.name} ${row.voice} ${row.company}`.toLowerCase().includes(query.toLowerCase()))}
      rowKey={(row) => `${row.companyId}/${row.agentId}`} columns={[
        { key: 'name', label: 'Agent', render: (row) => <><strong>{row.name}</strong><small>{row.company}</small></> },
        { key: 'voice', label: 'Voice' }, { key: 'language', label: 'Language' },
        { key: 'number', label: 'Number', render: (row) => row.number || '—' },
        { key: 'provider', label: 'Provider' }, { key: 'version', label: 'Script', render: (row) =>
          row.version ? <>v{row.version.versionNumber}<small>{titleCase(row.version.status)}</small></> : '—' },
        { key: 'readiness', label: 'Readiness', render: (row) => <Pill value={row.readiness} /> },
        { key: 'performance', label: 'Calls', render: (row) => row.performance ? `${row.performance.calls} · ${row.performance.connected} connected` : '—' },
        { key: 'actions', label: 'Actions', render: (row) => <ActionButton onClick={() => {
          setSelected(row); setVersionId(row.version?.versionId || ''); setTestReply(''); setTestPrompt(''); setPreview(false);
        }}>Review</ActionButton> }
      ]} />
    </Panel>}</Load>
    {selected && !confirm && <Modal title={selected.name} onClose={() => setSelected(null)} wide>
      <div className="ma-modal-form">
        <Details items={[['Company', selected.company], ['Voice', selected.voice], ['Language', selected.language], ['Calling readiness', titleCase(selected.readiness)]]} />
        <Load state={versions}>{(data) => <Choice label="Script version" value={versionId} change={(id) => { setVersionId(id); setTestReply(''); }}
          placeholder="Choose a version" choices={data.versions.map((row) => ({ id: row.versionId, name: `v${row.versionNumber} · ${row.label || titleCase(row.status)}` }))} />}</Load>
        {chosen && <Details items={[['Lifecycle', titleCase(chosen.status)], ['CRM revision', chosen.revision ?? 1], ['Provider version', chosen.sarvamAppVersion],
          ['Platform review', displayDate(chosen.reviewedAt)], ['Updated', displayDate(chosen.createdAt)]]} />}
        {chosen && can('agents.publish') && <div className="ma-actions"><ActionButton onClick={() => setPreview((value) => !value)}
          aria-expanded={preview}>{preview ? 'Hide script configuration' : 'Review script configuration'}</ActionButton></div>}
        {preview && <Load state={script}>{({ configuration }) => <div className="ma-stack">
          <Details items={[['Inbound greeting', configuration.inboundGreeting || '—'], ['Outbound greeting', configuration.outboundGreeting || '—']]} />
          <pre className="ma-preset-text">{configuration.systemPrompt || 'No system prompt saved.'}</pre>
        </div>}</Load>}
        {chosen && can('agents.execute') && <Field label="Test message" hint="Runs a text simulation against the saved script version.">
          <textarea rows={3} maxLength={1000} value={testPrompt} onChange={(e) => setTestPrompt(e.target.value)} /></Field>}
        {testReply && <div><strong>Assistant response</strong><p className="ma-preset-text">{testReply}</p></div>}
        <Notice error={mutation.error} success={mutation.success} />
        <div className="ma-actions ma-end">
          {can('agents.execute') && <ActionButton disabled={!chosen || !testPrompt.trim()} onClick={() => setConfirm('test')}>Run text test</ActionButton>}
          {can('agents.approve') && <ActionButton disabled={!chosen || !preview || !script.data || chosen.status === 'archived'}
            onClick={() => setConfirm('approve')}>Approve revision</ActionButton>}
          {can('agents.publish') && <ActionButton primary disabled={!chosen?.reviewedAt || !['tested', 'committed'].includes(chosen.status)}
            onClick={() => setConfirm('publish')}>Publish version</ActionButton>}
        </div>
      </div>
    </Modal>}
    {confirm && <Confirm title={confirm === 'test' ? 'Run agent text simulation'
      : confirm === 'approve' ? 'Approve saved script revision' : 'Publish to the shared phone line'}
      description={confirm === 'test' ? `Test ${selected.name} against the selected script. This uses model credits.`
        : confirm === 'approve' ? 'The approval applies to the displayed revision. Publication is a separate action.'
        : `${selected.company} will use this version on the shared line once the provider verifies the deployment.`}
      onClose={() => setConfirm('')} danger={confirm === 'publish'} onSubmit={async (approval) => {
        if (confirm === 'test') {
          const result = await mutation.run(`${versionPath}/${versionId}/test`, { method: 'POST', body: { ...approval, message: testPrompt } }, 'Text test completed');
          setTestReply(result.reply);
        } else await mutation.run(`${versionPath}/${versionId}/${confirm}`, { method: 'POST',
          body: { ...approval, expectedRevision: chosen.revision ?? 1 } }, confirm === 'approve' ? 'Revision approved' : 'Deployment verified');
      }} />}
  </>;
}

const defaultNumber = { number: '', label: '', provider: 'Sarvam', companyId: '', direction: 'both', status: 'registered', expectedRevision: 0 };

export function Numbers({ can }) {
  const [params] = useSearchParams();
  const state = useMasterData('/numbers');
  const workspaces = useMasterData('/companies');
  const mutation = useMasterMutation(state.refresh);
  const [form, setForm] = useState(null);
  const [history, setHistory] = useState(null);
  const [action, setAction] = useState('');
  const [routeCompany, setRouteCompany] = useState('');
  const [versionId, setVersionId] = useState('');
  const agentCatalog = useMasterData(action === 'route' ? '/agents' : '');
  const routingAgents = agentCatalog.data?.agents.filter((agent) => agent.companyId === routeCompany && agent.version?.status === 'live') || [];
  const companies = (workspaces.data?.companies || []).filter((row) => row.status === 'active');
  return <>
    <PageHeading title="Phone Numbers" detail="Shared provider routing and authorized number assignments.">
      {can('numbers.edit') && <ActionButton primary onClick={() => setForm({ ...defaultNumber, companyId: params.get('company') || '' })}><Plus size={16} /> Register number</ActionButton>}
    </PageHeading>
    <Notice error={mutation.error} success={mutation.success} />
    <Load state={state}>{({ shared, numbers }) => <>
      <Panel title="Shared Sarvam line" action={<Pill value={shared.status} />}>
        <div className="ma-panel-body ma-stack">
          <Details items={[['Number', shared.number], ['Assigned company', shared.company], ['Inbound', shared.live ? 'Active' : 'Unverified'],
            ['Outbound', shared.outboundReady ? 'Ready' : 'Blocked'], ['Last verified', displayDate(shared.verifiedAt)]]} />
          {can('numbers.execute') && <div className="ma-actions">
            <ActionButton onClick={() => setAction('verify')}>Verify provider line</ActionButton>
            <ActionButton onClick={() => setAction('route')}>Reassign live routing</ActionButton>
            <ActionButton onClick={() => setHistory(shared.history || [])}>Routing history</ActionButton>
          </div>}
        </div>
      </Panel>
      <Panel title="Number inventory" detail="Register and reserve company phone numbers." action={<Pill value="Dedicated routing coming soon" />}>
        <Table rows={numbers.filter((row) => !params.get('company') || row.companyId === params.get('company'))} rowKey={(row) => row.recordId}
          columns={[
            { key: 'number', label: 'Number', render: (row) => <><strong>{row.value.number}</strong><small>{row.value.label}</small></> },
            { key: 'provider', label: 'Provider', render: (row) => row.value.provider },
            { key: 'company', label: 'Company', render: (row) => row.company || 'Unassigned' },
            { key: 'direction', label: 'Routing preference', render: (row) => titleCase(row.value.direction) },
            { key: 'status', label: 'Inventory status', render: (row) => <Pill value={row.value.status} /> },
            { key: 'verification', label: 'Provider status', render: () => <Pill value="unverified" /> },
            { key: 'actions', label: 'Actions', render: (row) => <div className="ma-actions">
              {can('numbers.edit') && <ActionButton onClick={() => setForm({ ...defaultNumber, number: row.value.number, label: row.value.label,
                provider: row.value.provider, direction: row.value.direction, status: row.value.status,
                companyId: row.companyId, expectedRevision: row.revision })}>Configure</ActionButton>}
              <ActionButton onClick={() => setHistory(row.value.history || [])}>History</ActionButton>
            </div> }
          ]} emptyTitle="No numbers registered" />
      </Panel>
    </>}</Load>
    {form && action !== 'save' && <Modal title={form.expectedRevision ? 'Configure number' : 'Register number'} onClose={() => setForm(null)}>
      <form className="ma-modal-form" onSubmit={(event) => { event.preventDefault(); setAction('save'); }}>
        <Field label="Phone number" hint="International format, such as + followed by the country code.">
          <input required type="tel" readOnly={form.expectedRevision > 0} value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} /></Field>
        <Field label="Label"><input required value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
        <Field label="Provider"><input required value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} /></Field>
        <Choice label="Assigned company" placeholder="Unassigned" value={form.companyId}
          change={(companyId) => setForm({ ...form, companyId })} choices={companies.map((row) => ({ id: row.companyId, name: row.name }))} />
        <Choice label="Direction" value={form.direction} change={(direction) => setForm({ ...form, direction })}
          choices={['inbound', 'outbound', 'both'].map((id) => ({ id, name: titleCase(id) }))} />
        <Choice label="Inventory status" value={form.status} change={(status) => setForm({ ...form, status })}
          choices={['registered', 'disabled'].map((id) => ({ id, name: titleCase(id) }))} />
        <div className="ma-actions ma-end"><ActionButton type="submit" primary>Review change</ActionButton></div>
      </form>
    </Modal>}
    {history && <Modal title="Assignment history" onClose={() => setHistory(null)} wide>
      <Table rows={history} rowKey={(row) => row.at} columns={[
        { key: 'at', label: 'Timestamp', render: (row) => displayDate(row.at) },
        { key: 'companyId', label: 'Assigned to', render: (row) => companies.find((company) => company.companyId === row.companyId)?.name || row.companyId || 'Unassigned' },
        { key: 'status', label: 'Status' }, { key: 'reason', label: 'Reason', render: (row) => row.reason || row.action }
      ]} />
    </Modal>}
    {action === 'route' && <Modal title="Select a previously live script" onClose={() => setAction('')}>
      <div className="ma-modal-form">
        <Choice label="Company" placeholder="Select a company" value={routeCompany} change={(id) => { setRouteCompany(id); setVersionId(''); }}
          choices={companies.map((company) => ({ id: company.companyId, name: company.name }))} />
        <Choice label="Published version" placeholder="Select a live version" value={versionId} change={setVersionId}
          choices={routingAgents.map((agent) => ({ id: agent.version.versionId, name: `${agent.name} · v${agent.version.versionNumber}` }))} />
        <Notice error={agentCatalog.error} />
        <div className="ma-actions ma-end"><ActionButton primary disabled={!versionId} onClick={() => setAction('confirm-route')}>Review routing change</ActionButton></div>
      </div>
    </Modal>}
    {['save', 'verify', 'confirm-route'].includes(action) && <Confirm title={action === 'save' ? 'Save inventory assignment'
      : action === 'verify' ? 'Verify shared line' : 'Change production routing'}
    description={action === 'confirm-route' ? 'The selected company will become the shared line owner after provider verification.' : undefined}
    onClose={() => setAction('')} danger={action === 'confirm-route'} onSubmit={async (approval) => {
      if (action === 'save') {
        await mutation.run('/numbers', { method: 'PUT', body: { ...form, ...approval } }, 'Number inventory saved');
        setForm(null);
      } else if (action === 'verify') {
        const payload = await mutation.run('/numbers/shared/verify', { method: 'POST', body: approval }, 'Provider check completed');
        if (!payload.verified) throw new Error('Provider verification did not succeed.');
      } else await mutation.run('/numbers/shared/route', { method: 'POST',
        body: { ...approval, companyId: routeCompany, versionId } }, 'Shared routing verified');
    }} />}
  </>;
}

export function CampaignMonitor({ mode, can }) {
  const queues = mode === 'queues';
  const [params] = useSearchParams();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState(null);
  const [action, setAction] = useState('');
  const [itemId, setItemId] = useState('');
  const state = useMasterData(queues ? '/queues' : '/campaigns', { interval: 20_000 });
  const queuePath = selected ? `/companies/${selected.companyId}/queues/${selected.campaignId}` : '';
  const jobs = useMasterData(queuePath, { interval: 15_000 });
  const mutation = useMasterMutation(() => { jobs.refresh(); state.refresh(); });
  return <>
    <PageHeading title={queues ? 'Calling Queues' : 'Campaign Monitor'} detail="Monitor campaign execution across companies.">
      <ActionButton onClick={state.refresh}><RefreshCw size={15} /> Refresh</ActionButton>
    </PageHeading>
    <Notice error={mutation.error} success={mutation.success} />
    <Load state={state}>{(data) => <>
      <Panel title="Worker health" action={<Pill value={data.worker.active ? 'active' : 'stopped'} />}>
        <div className="ma-panel-body"><Details items={[['Queue engine', data.worker.mode], ['Last tick', displayDate(data.worker.lastTickAt)],
          ['Last dial reported error', data.worker.hadError ? 'Yes' : 'No']]} /></div>
      </Panel>
      <Panel>
        <div className="ma-toolbar"><SearchField value={query} change={setQuery} label="Find campaign or company" />
          <select aria-label="Campaign status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {['draft', 'scheduled', 'running', 'paused', 'completed', 'failed', 'cancelled', 'archived'].map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
          </select></div>
        <Table rows={(data.queues || data.campaigns).filter((row) => (!params.get('company') || row.companyId === params.get('company'))
          && (!status || (row.archived ? 'archived' : row.status) === status)
          && `${row.name} ${row.company}`.toLowerCase().includes(query.toLowerCase()))}
        rowKey={(row) => `${row.companyId}/${row.campaignId}`} caption={queues ? 'Campaign queues' : 'Campaign monitor'} columns={[
          { key: 'name', label: 'Campaign', render: (row) => <strong>{row.name}</strong> }, { key: 'company', label: 'Company' },
          { key: 'agent', label: 'Agent', render: (row) => row.agent || '—' },
          { key: 'status', label: 'Status', render: (row) => <Pill value={row.archived ? 'archived' : row.status} /> },
          ...(queues ? [{ key: 'queued', label: 'Queued' }, { key: 'active', label: 'Active' }, { key: 'failed', label: 'Failed' }, { key: 'retry', label: 'Retry' }]
            : [{ key: 'progress', label: 'Progress', render: (row) => <>{row.complete}/{row.total} {row.total > 0 && <progress
              className="ma-progress" value={row.complete} max={row.total} aria-label="Completed campaign contacts" />}</> },
            { key: 'connectionRate', label: 'Connection rate', render: (row) => row.connectionRate === null ? '—' : `${row.connectionRate}%` },
            { key: 'queued', label: 'Queued' }]),
          { key: 'actions', label: 'Actions', render: (row) => <ActionButton onClick={() => setSelected(row)}>Inspect queue</ActionButton> }
        ]} />
      </Panel>
    </>}</Load>
    {selected && !action && <Modal title={selected.name} onClose={() => setSelected(null)} wide><div className="ma-modal-form">
      <Details items={[['Workspace', selected.company], ['Status', titleCase(selected.status)], ['Queued', selected.queued], ['Active', selected.active]]} />
      {can('queues.execute') && !selected.archived && <div className="ma-actions">
        {['running', 'scheduled'].includes(selected.status) && <ActionButton onClick={() => setAction('pause')}>Pause</ActionButton>}
        {selected.status === 'paused' && <ActionButton onClick={() => setAction('resume')}>Resume</ActionButton>}
        {['running', 'scheduled', 'paused', 'failed'].includes(selected.status) && <ActionButton danger onClick={() => setAction('cancel')}>Cancel campaign</ActionButton>}
      </div>}
      <Load state={jobs}>{({ items, total }) => <><p className="ma-muted">Showing {items.length} of {total} queue items.</p>
        <Table rows={items} rowKey={(row) => row.itemId} columns={[{ key: 'itemId', label: 'Job' },
          { key: 'status', label: 'Status', render: (row) => <Pill value={row.status} /> }, { key: 'attempts', label: 'Attempts' },
          { key: 'nextAttemptAt', label: 'Next attempt', render: (row) => displayDate(row.nextAttemptAt) },
          { key: 'actions', label: 'Action', render: (row) => can('queues.execute') && selected.status === 'paused' && row.status === 'failed'
            ? <ActionButton onClick={() => { setItemId(row.itemId); setAction('retry'); }}>Review retry</ActionButton> : '—' }]} />
      </>}</Load>
    </div></Modal>}
    {action && <Confirm title={`${titleCase(action)} ${action === 'retry' ? 'queue item' : selected.name}`}
      description={action === 'resume' ? 'Resuming allows the worker to place calls when eligibility and calling hours permit.' : undefined}
      onClose={() => setAction('')} danger={action === 'cancel'} onSubmit={async (approval) => {
        const result = await mutation.run(queuePath, { method: 'POST', body: { ...approval, action, ...(action === 'retry' ? { itemId } : {}) } }, 'Queue updated');
        setSelected((row) => ({ ...row, status: result.campaignStatus || result.status }));
      }} />}
  </>;
}
