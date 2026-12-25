import { randomUUID } from 'node:crypto';
import { COMPANY_ROLES, resolvePlatformRole } from '../middleware/auth.js';
import { FEATURES, getPlatformSettings, platformError } from '../services/platformPolicy.js';
import { CONVERSATION_POLICY_TEMPLATES, INDUSTRY_SCRIPT_TEMPLATES, monthNow, saveVersionedRecord,
  timestamp, workspaceEditable, workspaceMember, workspaceOrError } from '../services/platformAdministration.js';
import { mapWithConcurrency, workspaceUsage } from '../services/platformOverview.js';
import * as schema from '../validation/masterAdmin.js';

export function mountMasterBusinessRoutes({ config, baseStore, registry, route, change, auditRead, loadOverview }) {
  const actor = (req) => req.masterAdmin;
  const lookup = async (kind, recordId) => {
    const row = await baseStore.getPlatformRecord(kind, recordId);
    if (!row) throw platformError('This platform record does not exist.', 404, 'PLATFORM_RECORD_NOT_FOUND');
    return row;
  };
  const company = async (id) => {
    await registry.refresh();
    return workspaceOrError(registry, id);
  };
  const scope = async (target) => {
    if (target === 'platform') return '';
    const value = target.split(':');
    if (value.length !== 2) throw platformError('Select a valid feature scope.');
    const [kind, id] = value;
    if (kind === 'company') return (await company(id)).companyId;
    if (kind !== 'role' || !COMPANY_ROLES.includes(id)) throw platformError('Select a valid feature scope.');
    return '';
  };

  route('get', '/usage', 'usage.view', null, async (req) => {
    const period = schema.period.safeParse(String(req.query.period || monthNow()));
    if (!period.success) throw platformError('Choose a month in YYYY-MM format.');
    const { workspaces, summary } = await loadOverview();
    const directory = new Map(summary.companyDirectory.map((row) => [row.companyId, row]));
    const requested = String(req.query.companyId || '');
    if (requested) workspaceOrError(registry, requested);
    const selected = workspaces.filter(({ company }) => !requested || company.companyId === requested);
    const records = await mapWithConcurrency(selected, async ({ company, calls, agents }) => {
      const usage = await workspaceUsage(registry.storeFor(company.companyId), calls,
        directory.get(company.companyId).users, agents.length, period.data);
      return { ...usage, companyId: company.companyId, company: company.name,
        calls: requested ? usage.calls : undefined };
    });
    return { period: period.data, usage: records };
  });
  for (const [url, kind, permission, defaults] of [
    ['templates', 'script_template', 'templates', INDUSTRY_SCRIPT_TEMPLATES],
    ['knowledge', 'knowledge_template', 'knowledge', CONVERSATION_POLICY_TEMPLATES]
  ]) {
    route('get', `/${url}`, `${permission}.view`, null, async () => {
      const saved = await baseStore.listPlatformRecords(kind);
      const names = new Set(saved.map((row) => row.recordId));
      return { templates: [...saved, ...defaults.filter((row) => !names.has(row.recordId))] };
    });
    route('post', `/${url}`, `${permission}.create`, schema.templateInput, (req) => change(req, {
      action: `${url}.created`, changes: { name: req.validated.name }
    }, async () => {
      if (req.validated.expectedRevision !== 0) throw platformError('New templates start at revision zero.');
      return { created: true, template: await saveVersionedRecord(baseStore, kind, randomUUID(), req.validated, actor(req)) };
    }));
    route('put', `/${url}/:id`, `${permission}.edit`, schema.templateInput, (req) => change(req, {
      action: req.validated.status === 'archived' ? `${url}.archived` : `${url}.updated`,
      resource: req.params.id, changes: { name: req.validated.name }
    }, async () => {
      const previous = await baseStore.getPlatformRecord(kind, req.params.id);
      if (!previous && !defaults.some((row) => row.recordId === req.params.id)) throw platformError('This template does not exist.', 404);
      return { template: await saveVersionedRecord(baseStore, kind, req.params.id, req.validated, actor(req)) };
    }));
  }

  route('get', '/tickets', 'tickets.view', null, async (req) => {
    const companyId = String(req.query.companyId || '');
    if (companyId) await company(companyId);
    const tickets = await baseStore.listPlatformRecords('ticket', companyId ? { companyId } : {});
    await auditRead(req, { action: 'tickets.directory_viewed', companyId, resource: 'support_tickets' });
    return { tickets: tickets.map((row) => ({ ...row, value: { ...row.value, messages: undefined } })) };
  });
  route('get', '/tickets/:id', 'tickets.view', null, async (req) => {
    const ticket = await lookup('ticket', req.params.id);
    await auditRead(req, { action: 'tickets.viewed', companyId: ticket.companyId, resource: ticket.recordId });
    return { ticket };
  });
  route('get', '/tickets/assignees/list', 'tickets.view', null, async () => ({
    assignees: (await baseStore.listUsers()).filter((user) => !user.status || user.status === 'active')
      .filter((user) => resolvePlatformRole(user, config)).map(({ userId, name }) => ({ userId, name }))
  }));
  route('post', '/tickets', 'tickets.create', schema.ticketInput, (req) => {
    const { companyId, message, ...fields } = req.validated;
    return change(req, { action: 'tickets.created', companyId }, async () => {
      const workspace = await company(companyId);
      const ticket = await baseStore.savePlatformRecord('ticket', randomUUID(), companyId, {
        ...fields, company: workspace.name, status: 'open', assigneeId: '', assignee: '',
        messages: [{ id: randomUUID(), type: 'reply', actor: actor(req).name, at: timestamp(), text: message }]
      });
      return { created: true, ticket };
    });
  });
  route('patch', '/tickets/:id', 'tickets.edit', schema.ticketUpdate, async (req) => {
    const current = await lookup('ticket', req.params.id);
    const { action, expectedRevision, text, assigneeId } = req.validated;
    return change(req, { action: `tickets.${action}`, companyId: current.companyId, resource: current.recordId }, async () => {
      const next = { ...current.value };
      if (['reply', 'note'].includes(action)) {
        if (!text) throw platformError('Enter a message.');
        next.messages = [...next.messages, { id: randomUUID(), type: action, actor: actor(req).name, at: timestamp(), text }];
      } else if (action === 'assign') {
        const assignee = assigneeId ? await baseStore.findCurrentUserById(assigneeId) : null;
        if (assigneeId && !resolvePlatformRole(assignee, config)) throw platformError('Select an active support member.');
        next.assigneeId = assignee?.userId || '';
        next.assignee = assignee?.name || '';
      } else if (action === 'escalate') {
        next.priority = 'urgent';
        next.status = 'escalated';
      } else next.status = action === 'resolve' ? 'resolved' : 'open';
      return { ticket: await baseStore.savePlatformRecord('ticket', current.recordId, current.companyId, next, expectedRevision) };
    });
  });

  route('get', '/announcements', 'announcements.view', null, async () => ({
    announcements: await baseStore.listPlatformRecords('announcement')
  }));
  for (const [method, endpoint] of [['post', '/announcements'], ['put', '/announcements/:id']]) {
    route(method, endpoint, 'announcements.publish', schema.announcementInput, async (req) => {
      const { expectedRevision, confirm, ...fields } = req.validated;
      const recordId = req.params.id || randomUUID();
      if (fields.status !== 'draft' && !confirm) throw platformError('Confirm publishing or archiving.');
      return change(req, { action: `announcements.${fields.status}`, resource: recordId, changes: { title: fields.title } }, async () => {
        await registry.refresh();
        for (const id of fields.companyIds) workspaceOrError(registry, id);
        if (req.params.id) await lookup('announcement', recordId);
        const announcement = await baseStore.savePlatformRecord('announcement', recordId, '', {
          ...fields, publishedAt: fields.status === 'published' ? timestamp() : ''
        }, expectedRevision);
        return { created: method === 'post', announcement };
      });
    });
  }

  route('get', '/features', 'features.view', null, async () => ({
    features: FEATURES, rules: await baseStore.listPlatformRecords('features'), roles: COMPANY_ROLES
  }));
  route('put', '/features/:scope', 'features.edit', schema.featuresInput, async (req) => {
    const companyId = await scope(req.params.scope);
    return change(req, { action: 'features.updated', companyId, resource: req.params.scope,
      changes: { flags: req.validated.flags, reason: req.validated.reason } }, async () => ({
      rule: await baseStore.savePlatformRecord('features', req.params.scope, companyId, req.validated.flags, req.validated.expectedRevision)
    }));
  });

  route('get', '/compliance/:companyId', 'compliance.view', null, async (req) => {
    const workspace = await company(req.params.companyId);
    const store = registry.storeFor(workspace.companyId);
    const [record, crmSettings, leads] = await Promise.all([
      baseStore.getPlatformRecord('compliance', workspace.companyId),
      Promise.resolve(registry.getRecord(workspace.companyId).settings), store.listLeads({ includeArchived: true })
    ]);
    return { companyId: workspace.companyId, policy: record?.value || {
      retentionDays: crmSettings?.retentionDays || 90,
      recordingEnabledByDefault: crmSettings?.recordingEnabledByDefault === true,
      exportsAllowed: true,
      callingHours: crmSettings?.callingHours || { start: '09:30', end: '19:00', timezone: 'Asia/Kolkata' }
    }, dncContacts: leads.filter((lead) => lead.doNotCall || lead.classification === 'DO_NOT_CALL').length,
    mandatoryDnc: true, mandatoryRecordingConsent: true, platformEnforced: Boolean(record) };
  });
  route('put', '/compliance/:companyId', 'compliance.edit', schema.complianceInput, async (req) => {
    await registry.refresh();
    const { companyId } = workspaceEditable(registry, req.params.companyId);
    const { retentionDays, exportsAllowed, recordingEnabledByDefault, start, end, workingDays, timezone, reason } = req.validated;
    return change(req, { action: 'compliance.updated', companyId, resource: 'workspace_policy',
      changes: { retentionDays, exportsAllowed, recordingEnabledByDefault, start, end, workingDays, timezone, reason } }, async () => {
      const existing = await baseStore.getPlatformRecord('compliance', companyId);
      const policy = await baseStore.savePlatformRecord('compliance', companyId, companyId, {
        retentionDays, exportsAllowed, recordingEnabledByDefault,
        callingHours: { start, end, workingDays, timezone }
      }, existing?.revision || 0);
      return { policy: policy.value };
    });
  });

  route('post', '/support-sessions', 'support.execute', schema.supportInput, async (req) => {
    const { companyId, reason } = req.validated;
    await company(companyId);
    if (!(await getPlatformSettings(baseStore)).security?.supportAccessEnabled) {
      throw platformError('Workspace support access is disabled.', 403, 'SUPPORT_DISABLED');
    }
    return change(req, { action: 'support.opened', companyId, changes: { reason } }, async () => {
      const session = await baseStore.savePlatformRecord('support_session', randomUUID(), companyId, {
        actorId: actor(req).userId, reason, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        closedAt: '', sessionVersion: Number(actor(req).userRecord.sessionVersion || 0)
      });
      return { created: true, session: { id: session.recordId, companyId, expiresAt: session.value.expiresAt } };
    });
  });
  const ownSupportSession = async (req) => {
    const session = await lookup('support_session', req.params.id);
    if (session.value.actorId !== actor(req).userId) throw platformError('Support session not found.', 404);
    return session;
  };
  route('get', '/support-sessions/:id', 'support.execute', null, async (req) => {
    const session = await ownSupportSession(req);
    if (session.value.closedAt || session.value.expiresAt <= timestamp()
      || session.value.sessionVersion !== Number(actor(req).userRecord.sessionVersion || 0)
      || !(await getPlatformSettings(baseStore)).security?.supportAccessEnabled) {
      throw platformError('This support session has expired.', 410, 'SUPPORT_EXPIRED');
    }
    const workspace = await company(session.companyId);
    await auditRead(req, { action: 'support.workspace_viewed', companyId: session.companyId, resource: session.recordId });
    const [campaigns, agents, users] = await Promise.all([
      registry.storeFor(session.companyId).listCampaigns(), registry.storeFor(session.companyId).listAgents(), baseStore.listUsers()
    ]);
    return { company: workspace.name, companyId: session.companyId, expiresAt: session.value.expiresAt, reason: session.value.reason,
      status: workspace.platformStatus, readiness: workspace.profileCompleteness,
      counts: { campaigns: campaigns.filter((row) => !row.isSample).length, agents: agents.length,
        users: users.filter((user) => workspaceMember(user, session.companyId)).length } };
  });
  route('post', '/support-sessions/:id/exit', 'support.execute', null, async (req) => {
    const session = await ownSupportSession(req);
    return change(req, { action: 'support.closed', companyId: session.companyId, resource: session.recordId }, async () => {
      if (!session.value.closedAt) await baseStore.savePlatformRecord('support_session', session.recordId,
        session.companyId, { ...session.value, closedAt: timestamp() }, session.revision);
      return { ok: true };
    });
  });

  route('get', '/settings', 'settings.view', null, async () => {
    const record = await baseStore.getPlatformRecord('settings', 'platform');
    const settings = Object.fromEntries(Object.entries(await getPlatformSettings(baseStore))
      .filter(([key]) => !['defaultPlanId', 'onboardingPolicy', 'approvalRequired'].includes(key)));
    return { settings, revision: record?.revision || 0 };
  });
  route('put', '/settings', 'settings.edit', schema.platformSettingsInput, async (req) => {
    const { expectedRevision, confirm, reason, ...fields } = req.validated;
    const previous = await getPlatformSettings(baseStore);
    if ((fields.maintenanceMode !== previous.maintenanceMode || fields.security.supportAccessEnabled !== previous.security?.supportAccessEnabled)
      && (!confirm || !reason || reason.length < 8)) {
      throw platformError('Confirm the maintenance or support policy change and enter a reason.');
    }
    return change(req, { action: 'settings.updated', resource: 'platform', changes: {
      maintenanceMode: fields.maintenanceMode, supportAccessEnabled: fields.security.supportAccessEnabled, reason
    } }, async () => {
      await baseStore.savePlatformRecord('settings', 'platform', '', { ...previous, ...fields }, expectedRevision);
      const settings = Object.fromEntries(Object.entries(await getPlatformSettings(baseStore))
        .filter(([key]) => !['defaultPlanId', 'onboardingPolicy', 'approvalRequired'].includes(key)));
      return { settings };
    });
  });
}
