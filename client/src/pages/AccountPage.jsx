import { Moon, Sun, UserRound } from 'lucide-react';
import { Button, Card, CardHeader, PageHeader } from '../components/UI.jsx';

export default function AccountPage({ user, company, darkMode, onToggleDarkMode }) {
  return <div className="space-y-5">
    <PageHeader title="My profile" subtitle="Your account and appearance preferences." />
    <Card>
      <CardHeader title="Account identity" />
      <div className="flex items-center gap-4 p-5">
        <div className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-teal-50 text-teal-700 dark:bg-teal-950 dark:text-teal-300"><UserRound className="h-6 w-6" /></div>
        <div className="min-w-0"><p className="font-semibold">{user?.name || 'Your account'}</p><p className="break-all text-sm text-slate-500">{user?.email}</p><p className="mt-1 text-xs text-slate-500">{company?.name || 'No company selected'} · {String(company?.accessRole || user?.role || '').replaceAll('_', ' ')}</p></div>
      </div>
    </Card>
    <Card><CardHeader title="Appearance" subtitle="Choose the theme for your workspace." /><div className="p-5"><Button onClick={onToggleDarkMode}>{darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}{darkMode ? 'Use light theme' : 'Use dark theme'}</Button></div></Card>
  </div>;
}
