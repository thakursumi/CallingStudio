import { Activity, Bot, Building2, Clock3, Headphones, Megaphone, Phone, Plus, RefreshCw, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { displayDate, displayNumber, titleCase, useMasterData } from '../api.js';
import { ActionButton, Empty, Load, Notice, PageHeading, Panel, Pill, Table, TextLink, masterPath, useMasterMutation } from '../ui.jsx';

const metrics = [
  ['totalCompanies', 'Total companies', Building2, 'Registered workspaces'],
  ['activeCompanies', 'Active companies', Activity, 'Operational workspaces'],
  ['totalUsers', 'Total users', Users, 'All registered accounts'],
  ['activeAgents', 'Active agents', Bot, 'In active workspaces'],
  ['totalCalls', 'Total calls', Phone, 'Recorded phone calls'],
  ['callMinutes', 'Call minutes', Clock3, 'Measured call duration'],
  ['activeCampaigns', 'Active campaigns', Megaphone, 'Running campaigns'],
  ['connectedCalls', 'Connected calls', Headphones, 'With a recorded connection']
];

export function Metric({ label, value, Icon, detail }) {
  return <article className="ma-metric"><div className="ma-metric-top">{label}{Icon && <span className="ma-metric-icon"><Icon size={16} aria-hidden="true" /></span>}</div>
    <strong>{value}</strong>{detail && <small>{detail}</small>}</article>;
}

function dateLabel(date) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(date));
}

function UsageChart({ daily }) {
  if (!daily?.length) return <Empty title="No call history" />;
  const max = Math.max(1, ...daily.map((day) => day.calls));
  const summary = daily.map((day) => `${dateLabel(day.date)}: ${day.calls} calls, ${day.connected} connected`).join('. ');
  return <div className="ma-chart" role="img" aria-label={`Calls over the last 14 days. ${summary}`}>
    <div className="ma-chart-bars" aria-hidden="true">
      {daily.map((day) => <div className="ma-chart-column" key={day.date} title={`${dateLabel(day.date)} · ${day.calls} calls · ${day.connected} connected`}>
        <span style={{ height: `${day.calls / max * 100}%` }} /><span style={{ height: `${day.connected / max * 100}%` }} /></div>)}
    </div>
    <div className="ma-chart-labels" aria-hidden="true">{daily.filter((_, index) => index % 3 === 0 || index === daily.length - 1)
      .map((day) => <span key={day.date}>{dateLabel(day.date)}</span>)}</div>
  </div>;
}

export function Overview({ can, mode }) {
  const analytics = mode === 'analytics';
  const state = useMasterData('/overview', { interval: 35_000 });
  const exportRun = useMasterMutation();
  return <>
    <PageHeading title={analytics ? 'Global Analytics' : 'Command Center'}
      detail={analytics ? 'Call activity across company workspaces.' : 'Company activity, calling infrastructure and issues that need attention.'}>
      <ActionButton onClick={state.refresh}><RefreshCw size={15} /> Refresh</ActionButton>
      {analytics && can('analytics.export') && <ActionButton disabled={exportRun.busy} onClick={async () => {
        try {
          const data = await exportRun.run('/analytics/export', {}, 'Export ready');
          const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
          const download = document.createElement('a');
          download.href = url; download.download = 'calling-studio-platform-analytics.json'; download.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch { /* The failure is shown above the metrics. */ }
      }}>Export JSON</ActionButton>}
      {can('companies.create') && !analytics && <Link to={masterPath('onboarding')} className="ma-button ma-primary"><Plus size={16} /> Add company</Link>}
    </PageHeading>
    <Notice error={exportRun.error} success={exportRun.success} />
    <Load state={state}>{(data) => <>
      <div className="ma-metrics">{metrics.map(([key, label, Icon, detail]) => <Metric key={key} label={label} Icon={Icon}
        value={displayNumber(data.metrics[key])} detail={detail} />)}</div>
      <div className="ma-layout-grid">
        <Panel title="Platform usage" detail="Phone calls over the last 14 days" action={<div className="ma-legend"><span>Calls</span><span>Connected</span></div>}>
          <UsageChart daily={data.daily} />
        </Panel>
        <Panel title="Action center" detail={`${data.actions.length} services need attention`} action={<TextLink to={masterPath('system')}>System health</TextLink>}>
          {data.actions.length ? <div className="ma-feed">
            {data.actions.map((issue) => <div key={issue.id} className="ma-feed-row">
              <div><strong>{issue.name}</strong><p>{issue.detail}</p></div><Pill value={issue.state} /></div>)}
          </div> : <Empty title="No issues reported" detail="No degraded or maintenance states were returned." />}
        </Panel>
      </div>
      <div className="ma-layout-grid">
        <Panel title="Agent performance" detail="Calls linked to an agent in the source workspace">
          <Table caption="Agent performance" rows={data.agentPerformance} rowKey={(row) => `${row.companyId}/${row.agentId}`}
            columns={[{ key: 'name', label: 'Agent', render: (row) => <><strong>{row.name}</strong><small>{row.company}</small></> },
              { key: 'calls', label: 'Calls' }, { key: 'connected', label: 'Connected' },
              { key: 'seconds', label: 'Minutes', render: (row) => displayNumber(Math.round(row.seconds / 6) / 10) }]} />
        </Panel>
        <div className="ma-stack">
          <Panel title="Company growth" detail="Workspace creation dates in the last 14 days">
            <div className="ma-panel-body"><strong>{displayNumber(data.daily.reduce((sum, row) => sum + row.companiesAdded, 0))} new workspaces</strong></div>
          </Panel>
          <Panel title="Provider usage" detail="Recorded phone calls grouped by provider">
            {data.providerUsage.length ? <div className="ma-feed">{data.providerUsage.map((row) => <div key={row.provider} className="ma-feed-row">
              <strong>{row.provider}</strong><span>{displayNumber(row.calls)} calls</span></div>)}</div> : <Empty title="No provider calls" />}
          </Panel>
        </div>
      </div>
      {!analytics && <div className="ma-layout-grid">
        <Panel title="Recent platform activity">
          {data.recent.length ? <div className="ma-feed">{data.recent.map((entry, index) => <div key={`${entry.timestamp}:${index}`} className="ma-feed-row">
            <div><strong>{titleCase(entry.action.replaceAll('.', ' '))}</strong>{entry.actor && <p>{entry.actor}</p>}</div>
            <time dateTime={entry.timestamp}>{displayDate(entry.timestamp)}</time>
          </div>)}</div> : <Empty title="No recorded platform activity" />}
        </Panel>
      </div>}
    </>}</Load>
  </>;
}

export function OperationsHealth({ can, mode }) {
  const providers = mode === 'providers';
  const state = useMasterData(providers ? '/providers' : '/system', { interval: 40_000 });
  const mutation = useMasterMutation(state.refresh);
  return <>
    <PageHeading title={providers ? 'Provider Management' : 'System Health'}
      detail={providers ? 'Provider status and connection checks.' : 'Current diagnostics and observed service changes.'}>
      {!providers && can('settings.edit') && <ActionButton onClick={() => mutation.run('/system/check', { method: 'POST' }, 'Diagnostics checked').catch(() => {})}
        disabled={mutation.busy}><RefreshCw size={15} /> {mutation.busy ? 'Checking…' : 'Run checks'}</ActionButton>}
    </PageHeading>
    <Notice error={mutation.error} success={mutation.success} />
    <Load state={state}>{(data) => <>
      <Panel title={providers ? 'Connected services' : 'Service diagnostics'}>
        <Table columns={[{ key: 'name', label: 'Service' }, { key: 'state', label: 'Status', render: (row) => <Pill value={row.state} /> },
          { key: 'detail', label: 'Details', render: (row) => <span className="ma-wrap-cell">{row.detail}</span> },
          { key: 'lastSuccessAt', label: 'Last successful check', render: (row) => displayDate(row.lastSuccessAt) }]}
        rows={data.providers || data.services || []} rowKey={(row) => row.id} caption="Service status" />
      </Panel>
      {!providers && <Panel title="Observed status changes" detail="Recorded during checks from this console">
        <Table rows={data.incidents || []} rowKey={(row) => row.recordId} columns={[
          { key: 'service', label: 'Service', render: (row) => row.value.service },
          { key: 'state', label: 'State', render: (row) => <Pill value={row.value.state} /> },
          { key: 'detail', label: 'Details', render: (row) => <span className="ma-wrap-cell">{row.value.detail}</span> },
          { key: 'time', label: 'Observed at', render: (row) => displayDate(row.value.observedAt) }
        ]} emptyTitle="No status changes recorded" />
      </Panel>}
    </>}</Load>
  </>;
}
