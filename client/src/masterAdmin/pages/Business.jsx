import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { displayDate, displayNumber, titleCase, useMasterData } from '../api.js';
import { ActionButton, Field, Load, Modal, Notice, PageHeading, Panel, Pill, SearchField, Table, TextLink, masterPath, useMasterMutation } from '../ui.jsx';
import { Choice } from './Companies.jsx';

export function Usage() {
  const [params, setParams] = useSearchParams();
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const companyId = params.get('company') || '';
  const companies = useMasterData('/companies');
  const state = useMasterData(period ? `/usage?period=${period}&companyId=${encodeURIComponent(companyId)}` : '');
  return <>
    <PageHeading title="Measured Usage" detail="Recorded call activity and workspace inventory." />
    <Panel><div className="ma-toolbar">
      <Field label="Month (UTC)"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
      <Choice label="Workspace" placeholder="All companies" value={companyId} change={(value) => setParams(value ? { company: value } : {})}
        choices={(companies.data?.companies || []).map((row) => ({ id: row.companyId, name: row.name }))} />
    </div></Panel>
    <Load state={state}>{({ usage }) => <>
      <Panel title="Workspace measurements" detail="These are operational measurements from saved workspace records.">
        <Table rows={usage} rowKey={(row) => row.companyId} columns={[
          { key: 'company', label: 'Company', render: (row) => <TextLink to={masterPath(`usage?company=${row.companyId}`)}>{row.company}</TextLink> },
          { key: 'callAttempts', label: 'Attempts' }, { key: 'measuredMinutes', label: 'Measured minutes' },
          { key: 'storage', label: 'Recorded storage', render: (row) => `${displayNumber(Math.round(row.storedRecordingBytes / 1024 / 10.24) / 100)} MB` },
          { key: 'agents', label: 'Agents' }, { key: 'users', label: 'Users' }
        ]} />
      </Panel>
      {companyId && usage[0] && <>
        <Panel title="Call usage ledger" detail="Recent deduplicated provider call records for this month">
          <Table rows={usage[0].calls || []} rowKey={(row) => row.callId} columns={[
            { key: 'callId', label: 'Call ID' }, { key: 'direction', label: 'Direction' },
            { key: 'status', label: 'Status', render: (row) => <Pill value={row.status} /> },
            { key: 'durationSeconds', label: 'Recorded seconds' }, { key: 'startedAt', label: 'Timestamp', render: (row) => displayDate(row.startedAt) }
          ]} />
        </Panel>
      </>}
    </>}</Load>
  </>;
}

export function Templates({ mode, can }) {
  const library = mode === 'knowledge';
  const endpoint = library ? '/knowledge' : '/templates';
  const state = useMasterData(endpoint);
  const mutation = useMasterMutation(state.refresh);
  const [query, setQuery] = useState('');
  const [row, setRow] = useState(null);
  const [form, setForm] = useState(null);
  const [preview, setPreview] = useState(null);
  const open = (entry) => {
    setRow(entry);
    setForm({ name: entry?.value.name || '', industry: entry?.value.industry || '',
      content: entry?.value.content || '', status: entry?.value.status || 'active', expectedRevision: entry?.revision || 0 });
  };
  return <>
    <PageHeading title={library ? 'Knowledge Management' : 'Script Templates'}
      detail={library ? 'Reusable conversation policies and industry knowledge templates.' : 'Versioned conversation starters for company script drafts.'}>
      {can(`${mode}.create`) && <ActionButton primary onClick={() => open(null)}><Plus size={15} /> New template</ActionButton>}
    </PageHeading>
    <Load state={state}>{({ templates }) => <Panel>
      <div className="ma-toolbar"><SearchField label="Search templates" value={query} change={setQuery} /></div>
      <Table rows={templates.filter((item) => `${item.value.name} ${item.value.industry}`.toLowerCase().includes(query.toLowerCase()))}
        rowKey={(item) => item.recordId} columns={[
          { key: 'name', label: 'Template', render: (item) => <strong>{item.value.name}</strong> },
          { key: 'industry', label: 'Industry', render: (item) => item.value.industry },
          { key: 'version', label: 'Version', render: (item) => item.revision ? `Version ${item.revision}` : 'Built-in' },
          { key: 'status', label: 'Status', render: (item) => <Pill value={item.value.status} /> },
          { key: 'actions', label: 'Actions', render: (item) => <div className="ma-actions"><ActionButton onClick={() => setPreview(item)}>Preview</ActionButton>
            {can(`${mode}.edit`) && <ActionButton onClick={() => open(item)}>Edit</ActionButton>}</div> }
        ]} />
    </Panel>}</Load>
    {preview && <Modal title={preview.value.name} onClose={() => setPreview(null)} wide><div className="ma-modal-form">
      <pre className="ma-preset-text">{preview.value.content}</pre>
      {(preview.value.history || []).length > 0 && <details><summary>Earlier versions</summary>
        {preview.value.history.map((item) => <details key={item.revision}><summary>Version {item.revision} · {displayDate(item.savedAt)}</summary>
          <pre className="ma-preset-text">{item.content}</pre></details>)}</details>}
    </div></Modal>}
    {form && <Modal title={row ? 'Edit template' : 'Create template'} onClose={() => setForm(null)} wide>
      <form className="ma-modal-form" onSubmit={async (event) => {
        event.preventDefault();
        try {
          await mutation.run(row ? `${endpoint}/${row.recordId}` : endpoint, { method: row ? 'PUT' : 'POST', body: form }, 'Template version saved');
          setForm(null);
        } catch { /* Failure appears in this form. */ }
      }}>
        <div className="ma-form-grid">
          <Field label="Template name"><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Industry"><input required value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} /></Field>
        </div>
        <Field label="Content"><textarea required rows={9} maxLength={12000} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
        <Choice label="Status" value={form.status} change={(status) => setForm({ ...form, status })}
          choices={[{ id: 'active', name: 'Active' }, { id: 'archived', name: 'Archived' }]} />
        <Notice error={mutation.error} />
        <div className="ma-actions ma-end"><ActionButton primary type="submit" disabled={mutation.busy}>Save template</ActionButton></div>
      </form>
    </Modal>}
  </>;
}
