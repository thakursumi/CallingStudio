import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  Building2,
  Clock,
  Moon,
  Plus,
  Save,
  ShieldCheck,
  Sun,
  Users
} from 'lucide-react';
import {
  Card,
  CardHeader,
  FriendlyErrorNotice,
  LoadingState,
  Modal,
  PageHeader,
  StatusNotice,
  StatusPill
} from '../../components/UI.jsx';
import { apiFetch } from '../../lib/api.js';
import { formatRoleLabel, humanizeError } from '../../lib/friendlyErrors.js';

export default function SettingsPage({ darkMode, onToggleDarkMode, uiMode = 'simple', user, company = null, telephonyStatus = null }) {
  const role = user?.role || 'agent';
  const isAdmin = role === 'admin';
  const canEditBusinessSettings = role === 'admin' || role === 'manager';
  const activeCompanyId = company?.companyId || '';
  const activeCompanyIdRef = useRef(activeCompanyId);
  activeCompanyIdRef.current = activeCompanyId;

  const [tab, setTab] = useState('business'); // 'business' | 'hours' | 'notifications' | 'privacy' | 'team'
  const [settings, setSettings] = useState(null);
  const [teamUsers, setTeamUsers] = useState([]);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [newUser, setNewUser] = useState({ name: '', email: '', password: '', role: 'agent' });

  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);
  const [errorObj, setErrorObj] = useState(null);

  const load = async () => {
    const requestCompanyId = activeCompanyId;
    setBusy(true);
    setErrorObj(null);
    try {
      const s = await apiFetch('/api/settings');
      if (activeCompanyIdRef.current !== requestCompanyId) return;
      setSettings(s.settings);
      if (isAdmin) {
        const uRes = await apiFetch('/api/auth/users').catch(() => ({ users: [] }));
        if (activeCompanyIdRef.current !== requestCompanyId) return;
        setTeamUsers(uRes.users || []);
      }
    } catch (err) {
      if (activeCompanyIdRef.current === requestCompanyId) setErrorObj(humanizeError(err));
    } finally {
      if (activeCompanyIdRef.current === requestCompanyId) setBusy(false);
    }
  };

  useEffect(() => {
    setSettings(null);
    setTeamUsers([]);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, activeCompanyId]);

  const handleSaveSettings = async (e) => {
    e?.preventDefault?.();
    if (!canEditBusinessSettings || !settings) return;
    setSaving(true);
    setNotice(null);
    setErrorObj(null);
    try {
      const res = await apiFetch('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          retentionDays: Number(settings.retentionDays || 90),
          recordingEnabledByDefault: Boolean(settings.recordingEnabledByDefault),
          requireExplicitRecordingConsent: Boolean(settings.requireExplicitRecordingConsent),
          privacyNotice: settings.privacyNotice || '',
          businessProfile: settings.businessProfile || {},
          callingHours: settings.callingHours || {},
          notificationPreferences: settings.notificationPreferences || {}
        })
      });
      setSettings(res.settings);
      setNotice('Settings saved and applied cleanly.');
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrorObj(null);
    try {
      await apiFetch('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify(newUser)
      });
      setUserModalOpen(false);
      setNewUser({ name: '', email: '', password: '', role: 'agent' });
      const uRes = await apiFetch('/api/auth/users');
      setTeamUsers(uRes.users || []);
      setNotice('New team member account created.');
    } catch (err) {
      setErrorObj(humanizeError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleChangeUserRole = async (userId, nextRole) => {
    setErrorObj(null);
    try {
      await apiFetch(`/api/auth/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole })
      });
      const uRes = await apiFetch('/api/auth/users');
      setTeamUsers(uRes.users || []);
      setNotice('Team member permission role updated.');
    } catch (err) {
      setErrorObj(humanizeError(err));
    }
  };

  if (busy && !settings) return <LoadingState label="Loading Calling Studio settings..." />;

  const tabs = [
    { id: 'business', label: 'Business Profile', icon: Building2 },
    { id: 'hours', label: 'Working Hours', icon: Clock },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'privacy', label: 'Data & Privacy', icon: ShieldCheck },
    ...(isAdmin ? [{ id: 'team', label: 'Team Members', icon: Users }] : [])
  ];

  const bp = settings?.businessProfile || {};
  const ch = settings?.callingHours || {};
  const np = settings?.notificationPreferences || {};

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Studio Configuration"
        title="Settings"
        subtitle="Manage settings for this company workspace, plus global account access."
        actions={
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-500" /> : <Moon className="w-3.5 h-3.5" />}
            {darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          </button>
        }
      />

      {errorObj && <FriendlyErrorNotice error={errorObj} showAdvanced={uiMode === 'advanced'} onDismiss={() => setErrorObj(null)} />}
      {notice && <StatusNotice type="success">{notice}</StatusNotice>}

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition ${
              tab === t.id
                ? 'bg-teal-600 text-white border-teal-600'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            }`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'business' && (
        <Card>
          <CardHeader
            title="Company Workspace Details"
            subtitle="Company identity, services, logo, and provider configuration are managed in Company & Scripts."
            action={<Link to="/company" className="text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline">Open Company &amp; Scripts →</Link>}
          />
          <form onSubmit={handleSaveSettings} className="p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="font-semibold">Business Name</span>
                <input
                  type="text"
                  readOnly
                  value={bp.businessName || ''}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Primary Project Name</span>
                <input
                  type="text"
                  disabled={!canEditBusinessSettings}
                  value={bp.projectName || ''}
                  onChange={(e) => setSettings((p) => ({ ...p, businessProfile: { ...(p.businessProfile || {}), projectName: e.target.value } }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">City / Region</span>
                <input
                  type="text"
                  disabled={!canEditBusinessSettings}
                  value={bp.city || ''}
                  onChange={(e) => setSettings((p) => ({ ...p, businessProfile: { ...(p.businessProfile || {}), city: e.target.value } }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Official Calling Number (Locked)</span>
                <input
                  type="text"
                  readOnly
                  value={telephonyStatus?.agentPhoneNumber || 'Provider number not verified'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-slate-600"
                />
              </label>
            </div>

            {canEditBusinessSettings && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex items-center gap-3">
                  {isAdmin && uiMode === 'advanced' && (
                    <>
                      <Link to="/automations" className="text-teal-700 dark:text-teal-400 font-semibold hover:underline">Manage Automations →</Link>
                      <Link to="/integrations" className="text-indigo-700 dark:text-indigo-400 font-semibold hover:underline">System Health &amp; Diagnostics →</Link>
                    </>
                  )}
                </div>
                <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-semibold">
                  <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            )}
          </form>
        </Card>
      )}

      {tab === 'hours' && (
        <Card>
          <CardHeader title="Safe Outbound Calling Hours" subtitle="Manual calls and campaigns use this timezone, business window and working-day schedule." />
          <form onSubmit={handleSaveSettings} className="p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="font-semibold">Start Time</span>
                <input
                  type="time"
                  disabled={!canEditBusinessSettings}
                  value={ch.start || '09:30'}
                  onChange={(e) => setSettings((p) => ({ ...p, callingHours: { ...(p.callingHours || {}), start: e.target.value } }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">End Time</span>
                <input
                  type="time"
                  disabled={!canEditBusinessSettings}
                  value={ch.end || '19:00'}
                  onChange={(e) => setSettings((p) => ({ ...p, callingHours: { ...(p.callingHours || {}), end: e.target.value } }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </label>
            </div>
            <label className="block max-w-sm space-y-1">
              <span className="font-semibold">Timezone</span>
              <input
                type="text"
                disabled={!canEditBusinessSettings}
                value={ch.timezone || 'Asia/Kolkata'}
                onChange={(e) => setSettings((p) => ({ ...p, callingHours: { ...(p.callingHours || {}), timezone: e.target.value } }))}
                placeholder="Asia/Kolkata"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <fieldset className="space-y-2">
              <legend className="font-semibold">Working days</legend>
              <div className="flex flex-wrap gap-2">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => {
                  const selected = (ch.workingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).includes(day);
                  return (
                    <label key={day} className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 ${selected ? 'border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200' : 'border-slate-200 dark:border-slate-700'}`}>
                      <input
                        type="checkbox"
                        disabled={!canEditBusinessSettings}
                        checked={selected}
                        onChange={(e) => setSettings((p) => {
                          const current = p.callingHours?.workingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
                          const next = e.target.checked ? [...current, day] : current.filter((value) => value !== day);
                          return { ...p, callingHours: { ...(p.callingHours || {}), workingDays: next } };
                        })}
                      />
                      {day}
                    </label>
                  );
                })}
              </div>
              {!(ch.workingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).length && <div className="text-rose-600">Choose at least one working day.</div>}
            </fieldset>
            <label className="block max-w-2xl space-y-1">
              <span className="font-semibold">Breaks (local time)</span>
              <input
                type="text"
                disabled={!canEditBusinessSettings}
                value={(ch.breaks || []).map((window) => `${window.start}-${window.end}`).join(', ')}
                onChange={(e) => setSettings((p) => ({
                  ...p,
                  callingHours: {
                    ...(p.callingHours || {}),
                    breaks: e.target.value.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
                      const [start, end] = part.split('-').map((value) => value.trim());
                      return { start, end };
                    }).filter((window) => /^\d{2}:\d{2}$/.test(window.start || '') && /^\d{2}:\d{2}$/.test(window.end || '')).slice(0, 12)
                  }
                }))}
                placeholder="13:00-14:00, 16:00-16:15"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
              />
              <span className="text-[10px] text-slate-500">Examples: 13:00-14:00, 16:00-16:15. Calls are blocked during each break.</span>
            </label>
            <label className="block max-w-2xl space-y-1">
              <span className="font-semibold">Holidays (company local date)</span>
              <input
                type="text"
                disabled={!canEditBusinessSettings}
                value={(ch.holidays || []).join(', ')}
                onChange={(e) => setSettings((p) => ({
                  ...p,
                  callingHours: {
                    ...(p.callingHours || {}),
                    holidays: [...new Set(e.target.value.split(',').map((value) => value.trim()).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)))].slice(0, 100)
                  }
                }))}
                placeholder="2026-01-26, 2026-08-15"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={!canEditBusinessSettings}
                checked={ch.respectDnd !== false}
                onChange={(e) => setSettings((p) => ({ ...p, callingHours: { ...(p.callingHours || {}), respectDnd: e.target.checked } }))}
              />
              <span>Always enforce global Do Not Call (DNC) protection across all campaigns and manual calls</span>
            </label>
            {canEditBusinessSettings && (
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 text-white font-semibold">
                <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save Working Hours'}
              </button>
            )}
          </form>
        </Card>
      )}

      {tab === 'notifications' && (
        <Card>
          <CardHeader title="Action Centre Alert Preferences" subtitle="Choose which alerts highlight inside your top notification bell" />
          <form onSubmit={handleSaveSettings} className="p-5 space-y-3 text-xs">
            {[
              { key: 'alertOnHotLeads', label: 'Highlight Highly Interested leads waiting for follow-up' },
              { key: 'alertOnHumanHandoff', label: 'Highlight calls where customer asked for a senior advisor' },
              { key: 'alertOnSiteVisitPending', label: 'Highlight unconfirmed appointment requests' },
              ...(isAdmin && uiMode === 'advanced'
                ? [{ key: 'alertOnIntegrationIssue', label: 'Highlight technical system, database, or webhook warnings (Admin)' }]
                : [])
            ].map((item) => (
              <label key={item.key} className="flex items-center gap-2.5 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditBusinessSettings}
                  checked={np[item.key] !== false}
                  onChange={(e) => setSettings((p) => ({
                    ...p,
                    notificationPreferences: { ...(p.notificationPreferences || {}), [item.key]: e.target.checked }
                  }))}
                />
                <span className="font-medium text-slate-800 dark:text-slate-100">{item.label}</span>
              </label>
            ))}
            {canEditBusinessSettings && (
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 text-white font-semibold mt-2">
                <Save className="w-3.5 h-3.5" /> Save Alert Preferences
              </button>
            )}
          </form>
        </Card>
      )}

      {tab === 'privacy' && (
        <Card>
          <CardHeader title="Customer Consent, Recording & Retention Policy" subtitle="Protect customer privacy and legal compliance" />
          <form onSubmit={handleSaveSettings} className="p-5 space-y-4 text-xs">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={!canEditBusinessSettings}
                checked={settings?.requireExplicitRecordingConsent !== false}
                onChange={(e) => setSettings((p) => ({ ...p, requireExplicitRecordingConsent: e.target.checked }))}
              />
              <span>Require explicit customer consent before saving or playing call audio recordings</span>
            </label>
            <label className="block space-y-1 max-w-xs">
              <span className="font-semibold">Call Record Retention (Days)</span>
              <input
                type="number"
                min={7}
                max={3650}
                disabled={!canEditBusinessSettings}
                value={settings?.retentionDays ?? 90}
                onChange={(e) => setSettings((p) => ({ ...p, retentionDays: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-semibold">Internal Privacy & Compliance Notice</span>
              <textarea
                rows={3}
                disabled={!canEditBusinessSettings}
                value={settings?.privacyNotice || ''}
                onChange={(e) => setSettings((p) => ({ ...p, privacyNotice: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </label>
            {canEditBusinessSettings && (
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 text-white font-semibold">
                <Save className="w-3.5 h-3.5" /> Save Privacy Settings
              </button>
            )}
          </form>
        </Card>
      )}

      {tab === 'team' && isAdmin && (
        <Card>
          <CardHeader
            title="Team Members & Role Permissions"
            subtitle="Business Owners/Managers oversee calls & approvals; Sales Executives follow up leads; Technical Admins manage integrations."
            action={
              <button
                type="button"
                onClick={() => setUserModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> Add Team Member
              </button>
            }
          />
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {teamUsers.map((u) => (
              <div key={u.userId} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-sm text-slate-900 dark:text-white">{u.name}</div>
                  <div className="text-slate-500">{u.email}</div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusPill tone={u.role === 'admin' ? 'indigo' : u.role === 'manager' ? 'teal' : 'slate'}>
                    {formatRoleLabel(u.role)}
                  </StatusPill>
                  <select
                    value={u.role}
                    onChange={(e) => handleChangeUserRole(u.userId, e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
                  >
                    <option value="agent">Sales Executive</option>
                    <option value="manager">Business Owner / Manager</option>
                    <option value="admin">Technical Admin</option>
                  </select>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Modal
        open={userModalOpen}
        onClose={() => setUserModalOpen(false)}
        title="Add Team Member Account"
        footer={
          <>
            <button type="button" onClick={() => setUserModalOpen(false)} className="px-3.5 py-2 rounded-lg border text-xs font-medium">Cancel</button>
            <button type="submit" form="create-user-form" disabled={saving} className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold">
              {saving ? 'Creating...' : 'Create Account'}
            </button>
          </>
        }
      >
        <form id="create-user-form" onSubmit={handleCreateUser} className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold">Full Name</span>
            <input required type="text" value={newUser.name} onChange={(e) => setNewUser((p) => ({ ...p, name: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Work Email</span>
            <input required type="email" value={newUser.email} onChange={(e) => setNewUser((p) => ({ ...p, email: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Temporary Password (min 8 characters)</span>
            <input required minLength={8} type="password" value={newUser.password} onChange={(e) => setNewUser((p) => ({ ...p, password: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Access Role</span>
            <select value={newUser.role} onChange={(e) => setNewUser((p) => ({ ...p, role: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
              <option value="agent">Sales Executive (leads, authorised calls, visits)</option>
              <option value="manager">Business Owner / Manager (campaigns, reports, approvals)</option>
              <option value="admin">Technical Admin (integrations, credentials, live deploy)</option>
            </select>
          </label>
        </form>
      </Modal>
    </div>
  );
}

