import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bot,
  Building2,
  FileText,
  Globe,
  Mic,
  Phone,
  PhoneForwarded,
  Settings2,
  Sparkles,
  Square,
  Volume2
} from 'lucide-react';
import { apiFetch } from '../../lib/api.js';

const LANGUAGE_LABELS = {
  'hi-IN': 'Hindi / Hinglish',
  hindi: 'Hindi / Hinglish',
  'en-IN': 'Indian English',
  english: 'Indian English',
  'en-hi': 'Hindi / Hinglish (Bilingual)',
  hinglish: 'Hindi / Hinglish'
};

function formatLanguageLabel(raw) {
  const key = String(raw || '').trim();
  if (!key) return 'Hindi / Hinglish';
  return LANGUAGE_LABELS[key] || LANGUAGE_LABELS[key.toLowerCase()] || key;
}

function formatVoiceLabel(voiceId, speakerCatalog = []) {
  const id = String(voiceId || '').trim();
  if (!id) return 'Default Voice';
  const found = speakerCatalog.find((s) => s.id === id);
  if (found?.label) return found.label;
  // Turn internal speaker identifiers like "simran_enhi_customer" into clean readable labels
  const primary = id.split('_')[0] || id;
  return primary.charAt(0).toUpperCase() + primary.slice(1);
}

function resolveAssistantName({ agent, selectedScript, company }) {
  const fromScript = String(selectedScript?.assistantName || '').trim();
  if (fromScript) return fromScript;
  const fromAgent = String(agent?.assistantName || '').trim();
  if (fromAgent) return fromAgent;

  // Check if the live configured greeting explicitly introduces an assistant name
  const greeting = String(selectedScript?.outboundGreeting || agent?.outboundGreeting || agent?.inboundGreeting || '');
  const match = greeting.match(/\bse\s+([A-Z][a-zA-Z]{2,24})\s+(?:baat|bol)\b/i)
    || greeting.match(/\b(?:i am|this is|i'm)\s+([A-Z][a-zA-Z]{2,24})\b/i);
  if (match?.[1]) return match[1];

  const fromCompany = String(company?.agentName || '').trim();
  if (fromCompany) return fromCompany;
  return String(agent?.name || 'AI Calling Assistant').trim();
}

export default function OutboundCallAssistantPanel({
  agent,
  company,
  selectedScript,
  telephonyStatus,
  speakerCatalog = [],
  transferState = null,
  loading = false
}) {
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const audioRef = useRef(null);

  useEffect(() => () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }, []);

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPreviewPlaying(false);
  };

  const handlePreviewVoice = async () => {
    if (previewPlaying) {
      stopPreview();
      return;
    }
    setPreviewBusy(true);
    setPreviewError('');
    try {
      const assistantName = resolveAssistantName({ agent, selectedScript, company });
      const rawGreeting =
        selectedScript?.outboundGreeting ||
        agent?.outboundGreeting ||
        agent?.inboundGreeting ||
        `Namaste, ${company?.name || agent?.business || 'hamari team'} se ${assistantName} baat kar rahi hoon.`;
      const sampleText = rawGreeting
        .replace(/\{\{\s*(?:user_name|customer_name|name|first_name)\s*\}\}/gi, 'Rajesh')
        .replace(/\s+,/g, ',')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .slice(0, 320);

      const langRaw = String(agent?.primaryLanguage || 'hi-IN').toLowerCase();
      const languageCode = langRaw.startsWith('en') && !langRaw.includes('hi') ? 'en-IN' : 'hi-IN';

      const res = await apiFetch('/api/calls/tts', {
        method: 'POST',
        retryOnNetworkError: false,
        body: JSON.stringify({
          text: sampleText,
          languageCode,
          speaker: agent?.voice || 'simran_enhi_customer',
          model: agent?.ttsModel || 'bulbul:v4-flash',
          pace: Number(agent?.voicePace || 1.03),
          agentId: agent?.agentId || ''
        })
      });

      if (!res?.audioBase64) {
        throw new Error('Voice preview audio could not be generated right now.');
      }
      const audio = new Audio(`data:${res.mimeType || 'audio/wav'};base64,${res.audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => {
        setPreviewPlaying(false);
        audioRef.current = null;
      };
      audio.onerror = () => {
        setPreviewPlaying(false);
        audioRef.current = null;
        setPreviewError('Could not play audio in this browser.');
      };
      setPreviewPlaying(true);
      await audio.play();
    } catch (err) {
      setPreviewPlaying(false);
      setPreviewError(err?.message || 'Voice preview is temporarily unavailable.');
    } finally {
      setPreviewBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs p-5 space-y-4 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-slate-200 dark:bg-slate-800" />
          <div className="space-y-2 flex-1">
            <div className="h-4 w-40 rounded bg-slate-200 dark:bg-slate-800" />
            <div className="h-3 w-28 rounded bg-slate-100 dark:bg-slate-800/80" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800/70" />
          ))}
        </div>
      </div>
    );
  }

  const assistantName = resolveAssistantName({ agent, selectedScript, company });
  const companyName = company?.name || agent?.business || 'Company not loaded';
  const outboundReady = telephonyStatus?.outboundReady === true;
  const accountCalling = telephonyStatus?.providerAccountMode === 'customer_account';
  const companyLive = accountCalling || Boolean(company?.isLive);
  const ready = outboundReady && companyLive && Boolean(selectedScript?.published);
  const callingNumber = companyLive ? telephonyStatus?.agentPhoneNumber || 'Not configured' : 'Not assigned to this phone line';
  const availabilityLabel = ready
    ? 'Available'
    : !companyLive
      ? 'Not Active on Phone Line'
      : outboundReady && !selectedScript?.published
        ? 'Publication needed'
      : telephonyStatus
        ? 'Unavailable'
        : 'Checking…';
  const availabilityTone = ready
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
    : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800';

  const transferCfg = transferState?.config || agent?.humanTransferConfig || {};
  const transferEnabled = Boolean(transferCfg.enabled);
  const transferSummary = transferEnabled
    ? (transferCfg.executiveName ? `Enabled · ${transferCfg.executiveName}` : 'Enabled')
    : 'Disabled';

  const languageLabel = formatLanguageLabel(selectedScript?.primaryLanguage || agent?.primaryLanguage);
  const voiceLabel = formatVoiceLabel(selectedScript?.voice || agent?.voice, speakerCatalog);
  const scriptLabel = selectedScript?.name || 'No approved script selected';

  const infoRows = [
    { icon: Building2, label: 'Company', value: companyName },
    { icon: Globe, label: 'Language', value: languageLabel },
    { icon: Mic, label: 'Voice', value: voiceLabel },
    { icon: Phone, label: 'Calling Number', value: callingNumber, mono: true },
    { icon: PhoneForwarded, label: 'Human Transfer', value: transferSummary }
  ];

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-col h-full">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200/70 dark:border-teal-800 flex items-center justify-center text-teal-700 dark:text-teal-300 shrink-0" aria-label={`${assistantName} avatar`}>
            <span className="text-xs font-bold">{assistantName.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || <Bot className="w-5 h-5" />}</span>
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Your AI Calling Assistant</p>
            <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">{assistantName}</h2>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold shrink-0 ${availabilityTone}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${ready ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          {availabilityLabel}
        </span>
      </div>

      {/* Body */}
      <div className="p-5 flex-1 flex flex-col justify-between gap-4">
        <div className="space-y-3">
          {/* Active Selected Calling Script Highlight */}
          <div className="rounded-xl border border-teal-200/80 dark:border-teal-800/70 bg-teal-50/40 dark:bg-teal-950/25 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-teal-700 dark:text-teal-300">
              <FileText className="w-3.5 h-3.5 shrink-0" />
              Selected Calling Script
            </div>
            <p className="mt-1 text-xs font-bold text-slate-900 dark:text-white leading-snug">
              {scriptLabel}
            </p>
          </div>

          {/* Key Assistant Configuration Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {infoRows.map((row) => (
              <div
                key={row.label}
                className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 px-3 py-2.5"
              >
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  <row.icon className="w-3 h-3 shrink-0" />
                  {row.label}
                </div>
                <div
                  className={`mt-1 text-xs font-semibold text-slate-800 dark:text-slate-100 truncate ${row.mono ? 'font-mono' : ''}`}
                  title={row.value}
                >
                  {row.value}
                </div>
              </div>
            ))}
          </div>

          {previewError && (
            <p className="text-[11px] text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-lg px-3 py-2">
              {previewError}
            </p>
          )}
        </div>

        {/* Action Buttons */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={previewBusy}
            onClick={handlePreviewVoice}
            className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 hover:bg-teal-100/80 dark:bg-teal-950/40 dark:hover:bg-teal-950/70 text-teal-800 dark:text-teal-200 px-3.5 py-2.5 text-xs font-semibold transition disabled:opacity-50"
          >
            {previewPlaying ? <Square className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            {previewBusy ? 'Loading Voice…' : previewPlaying ? 'Stop Preview' : 'Preview Voice'}
          </button>
          <Link
            to="/agents?test=1"
            className="flex-1 min-w-[120px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2.5 text-xs font-semibold transition"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Test Agent
          </Link>
          <Link
            to="/agents?tab=business"
            className="flex-1 min-w-[120px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2.5 text-xs font-semibold transition"
          >
            <Settings2 className="w-3.5 h-3.5" />
            Configure
          </Link>
        </div>
      </div>
    </div>
  );
}
