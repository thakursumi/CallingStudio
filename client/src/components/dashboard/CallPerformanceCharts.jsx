import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { BarChart3, ChartNoAxesCombined } from 'lucide-react';
import { Card, CardHeader, EmptyState } from '../UI.jsx';

const COLORS = {
  primary: '#6254e8',
  incoming: '#0ea5e9',
  completed: '#10b981',
  busy: '#f59e0b',
  missed: '#fb923c',
  failed: '#ef4444',
  slate: '#94a3b8'
};

function shortDate(isoDay) {
  if (!isoDay || isoDay.length < 10) return isoDay || '';
  const [year, month, day] = isoDay.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(day)} ${months[Number(month) - 1] || year}`;
}

const axisStyle = { fontSize: 10, fill: 'var(--chart-text)' };
const tooltipStyle = {
  borderRadius: 12,
  borderColor: 'var(--app-border)',
  backgroundColor: 'var(--app-surface)',
  color: 'var(--app-text)',
  fontSize: 11,
  boxShadow: '0 10px 28px rgba(16,24,40,.12)'
};

export default function CallPerformanceCharts({ data, metrics }) {
  const totalCalls = metrics?.totalCalls || 0;
  const completionRate = metrics?.callSuccessRatePct || 0;
  const daily = (data?.dailyCallVolume || []).map((row) => ({
    date: shortDate(row.date),
    fullDate: row.date,
    incoming: row.inbound || 0,
    outgoing: row.outbound || 0
  }));
  const outcomes = [
    { name: 'Completed', value: metrics?.aiConversationsCompleted || 0, color: COLORS.completed },
    { name: 'Line busy', value: metrics?.busyCalls || 0, color: COLORS.busy },
    { name: 'No answer', value: metrics?.noAnswerCalls || 0, color: COLORS.missed },
    { name: 'Failed or dropped', value: metrics?.failedCalls || 0, color: COLORS.failed },
    { name: 'In progress', value: metrics?.inProgressCalls || 0, color: COLORS.slate }
  ].filter((entry) => entry.value > 0);
  const classifiedCalls = outcomes.reduce((total, entry) => total + entry.value, 0);
  if (totalCalls > classifiedCalls) outcomes.push({ name: 'Other or unknown', value: totalCalls - classifiedCalls, color: '#cbd5e1' });
  const funnel = metrics?.conversionFunnel || [];
  const campaigns = (data?.campaignPerformance || []).slice(0, 5);

  return (
    <section aria-labelledby="dashboard-performance-title" className="space-y-3">
      <div className="flex items-end justify-between gap-3 px-0.5">
        <div><h2 id="dashboard-performance-title" className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white">Performance</h2><p className="mt-0.5 text-[11px] text-slate-500">Real phone metrics · Asia/Kolkata</p></div>
      </div>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <Card className="min-w-0 overflow-hidden">
          <CardHeader title="Call activity" subtitle="Incoming and outgoing calls over time" />
          <div className="h-[250px] px-2 pb-3 pt-3 sm:px-4" role="img" aria-label="Bar chart of incoming and outgoing calls by day">
            {daily.length === 0 ? <EmptyState icon={BarChart3} title="No calls in this range" description="Choose a wider date range to view call activity." /> : <ResponsiveContainer width="100%" height="100%"><BarChart data={daily} margin={{ top: 8, right: 5, bottom: 0, left: -22 }} barGap={3}><CartesianGrid stroke="var(--chart-grid)" vertical={false} strokeDasharray="3 4" /><XAxis dataKey="date" tick={axisStyle} tickLine={false} axisLine={false} minTickGap={14} /><YAxis allowDecimals={false} tick={axisStyle} tickLine={false} axisLine={false} /><Tooltip contentStyle={tooltipStyle} labelFormatter={(_, payload) => payload?.[0]?.payload?.fullDate || ''} /><Legend wrapperStyle={{ fontSize: 10, color: 'var(--chart-text)' }} /><Bar name="Incoming" dataKey="incoming" fill={COLORS.incoming} radius={[4, 4, 0, 0]} maxBarSize={28} /><Bar name="Outgoing" dataKey="outgoing" fill={COLORS.primary} radius={[4, 4, 0, 0]} maxBarSize={28} /></BarChart></ResponsiveContainer>}
          </div>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader title="Call outcomes" subtitle={`${totalCalls} calls · ${completionRate}% completed`} />
          <div className="grid min-h-[250px] grid-cols-1 items-center gap-2 px-4 py-3 sm:grid-cols-[minmax(140px,.85fr)_1fr]">
            {outcomes.length === 0 ? <div className="sm:col-span-2"><EmptyState icon={ChartNoAxesCombined} title="No call outcomes yet" description="Call results appear after conversations are recorded." /></div> : <>
              <div className="h-[190px]" role="img" aria-label="Donut chart of call outcomes"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={outcomes} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={78} paddingAngle={3} stroke="var(--app-surface)">{outcomes.map((entry) => <Cell key={entry.name} fill={entry.color} />)}</Pie><Tooltip contentStyle={tooltipStyle} formatter={(value, name) => [`${value} calls`, name]} /></PieChart></ResponsiveContainer><div className="pointer-events-none -mt-[125px] text-center"><div className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">{totalCalls}</div><div className="text-[9px] text-slate-500">total calls</div></div></div>
              <div className="space-y-2.5">{outcomes.map((entry) => <div key={entry.name} className="flex items-center justify-between gap-2"><span className="inline-flex min-w-0 items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: entry.color }} /><span className="truncate">{entry.name}</span></span><span className="text-[11px] font-semibold text-slate-900 dark:text-white">{entry.value}</span></div>)}</div>
            </>}
          </div>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader title="Lead conversion" subtitle="Customers reached progressing to an appointment" />
          <div className="space-y-3.5 px-4 py-4">
            {funnel.length === 0 || !(funnel[0]?.count || 0) ? <EmptyState icon={ChartNoAxesCombined} title="No called customer cohort yet" description="Conversion stages are based on customers contacted in the selected range." /> : funnel.map((step, index) => <div key={step.stage} className="space-y-1.5"><div className="flex items-center justify-between gap-2 text-[11px]"><span className="font-medium text-slate-600 dark:text-slate-300">{step.stage}</span><span className="whitespace-nowrap font-semibold text-slate-900 dark:text-white">{step.count}<span className="ml-1.5 text-[10px] font-normal text-slate-400">{step.pctOfStart}%</span></span></div><div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.max(Number(step.pctOfStart) || 0, step.count ? 2 : 0)}%`, backgroundColor: index === 0 ? COLORS.primary : index === funnel.length - 1 ? COLORS.completed : '#8b80ff' }} /></div></div>)}
          </div>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader title="Campaign performance" subtitle="Completed calls and high intent leads by campaign" />
          <div className="h-[250px] px-2 pb-3 pt-3 sm:px-4" role="img" aria-label="Bar chart of campaign results">
            {campaigns.length === 0 ? <EmptyState icon={BarChart3} title="No campaigns to compare" description="Create a campaign to see its call and lead performance here." /> : <ResponsiveContainer width="100%" height="100%"><BarChart data={campaigns} layout="vertical" margin={{ top: 4, right: 14, bottom: 0, left: 6 }} barGap={2}><CartesianGrid stroke="var(--chart-grid)" horizontal={false} strokeDasharray="3 4" /><XAxis type="number" allowDecimals={false} tick={axisStyle} tickLine={false} axisLine={false} /><YAxis type="category" dataKey="name" width={96} tick={axisStyle} tickLine={false} axisLine={false} /><Tooltip contentStyle={tooltipStyle} /><Legend wrapperStyle={{ fontSize: 10, color: 'var(--chart-text)' }} /><Bar name="Completed" dataKey="completed" fill={COLORS.primary} radius={[0, 4, 4, 0]} maxBarSize={18} /><Bar name="Qualified leads" dataKey="hotLeads" fill={COLORS.completed} radius={[0, 4, 4, 0]} maxBarSize={18} /></BarChart></ResponsiveContainer>}
          </div>
        </Card>
      </div>
    </section>
  );
}
