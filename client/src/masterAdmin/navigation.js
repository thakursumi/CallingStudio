import {
  Activity, BarChart3, Bell, BookOpen, Bot, Building2, ClipboardList,
  DatabaseBackup, FileText, Fingerprint, Headphones, LayoutDashboard, ListOrdered, Phone,
  PlusSquare, Settings, ShieldCheck, SlidersHorizontal, Users, Waypoints, Zap
} from 'lucide-react';

export const masterGroups = [
  { title: 'Overview', items: [
    { path: '', title: 'Command Center', icon: LayoutDashboard, permission: 'overview.view' },
    { path: 'live-calls', title: 'Live Call Monitor', icon: Activity, permission: 'calls.view' }
  ] },
  { title: 'Client Management', items: [
    { path: 'companies', title: 'Companies & Workspaces', icon: Building2, permission: 'companies.view' },
    { path: 'users', title: 'Users & Teams', icon: Users, permission: 'users.view' },
    { path: 'roles', title: 'Roles & Permissions', icon: Fingerprint, permission: 'roles.view' },
    { path: 'onboarding', title: 'Client Onboarding', icon: PlusSquare, permission: 'companies.create' }
  ] },
  { title: 'AI & Telephony', items: [
    { path: 'agents', title: 'AI Agents', icon: Bot, permission: 'agents.view' },
    { path: 'templates', title: 'Script Templates', icon: FileText, permission: 'templates.view' },
    { path: 'knowledge', title: 'Knowledge Management', icon: BookOpen, permission: 'knowledge.view' },
    { path: 'numbers', title: 'Phone Numbers', icon: Phone, permission: 'numbers.view' },
    { path: 'queues', title: 'Calling Queues', icon: ListOrdered, permission: 'queues.view' },
    { path: 'providers', title: 'Provider Management', icon: Waypoints, permission: 'providers.view' }
  ] },
  { title: 'Platform Operations', items: [
    { path: 'usage', title: 'Usage', icon: Zap, permission: 'usage.view' },
    { path: 'campaigns', title: 'Campaign Monitor', icon: ClipboardList, permission: 'queues.view' },
    { path: 'analytics', title: 'Global Analytics', icon: BarChart3, permission: 'analytics.view' },
    { path: 'system', title: 'System Health', icon: Activity, permission: 'system.view' },
    { path: 'tickets', title: 'Support Tickets', icon: Headphones, permission: 'tickets.view' },
    { path: 'announcements', title: 'Announcements', icon: Bell, permission: 'announcements.view' }
  ] },
  { title: 'Security & Configuration', items: [
    { path: 'compliance', title: 'Compliance & DNC', icon: ShieldCheck, permission: 'compliance.view' },
    { path: 'audit', title: 'Audit Logs', icon: ClipboardList, permission: 'audit.view' },
    { path: 'backups', title: 'Backup & Recovery', icon: DatabaseBackup, permission: 'backups.view' },
    { path: 'features', title: 'Feature Management', icon: SlidersHorizontal, permission: 'features.view' },
    { path: 'settings', title: 'Platform Settings', icon: Settings, permission: 'settings.view' }
  ] }
];
