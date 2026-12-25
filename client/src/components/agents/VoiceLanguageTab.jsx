import { useState } from 'react';
import { Plus, ShieldCheck, Trash2, Volume2 } from 'lucide-react';
import { Card, CardHeader } from '../UI.jsx';

export default function VoiceLanguageTab({
  fields,
  availableSpeakers = [],
  canEdit = false,
  isDefaultCompany = true,
  playingPreview = '',
  hasForbiddenPronunciation = false,
  onUpdateField,
  onPlayVoiceSample
}) {
  const [newWord, setNewWord] = useState({ term: '', spoken: '' });

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="Assistant Identity, Voice & Language"
          subtitle="Configure how your assistant introduces itself, which voice it speaks in, language style, and natural speaking pace."
        />
        <div className="p-5 space-y-5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Assistant Name */}
            <div className="space-y-1.5">
              <label className="block font-bold text-slate-800 dark:text-slate-200">Assistant Name</label>
              <input
                type="text"
                readOnly={!canEdit}
                value={fields.assistantDisplayName || ''}
                onChange={(e) => onUpdateField('assistantDisplayName', e.target.value)}
                placeholder="e.g., Priya"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-xs font-semibold focus:border-teal-500 focus:outline-none read-only:bg-slate-50"
              />
            </div>

            {/* Voice Selection + Preview */}
            <div className="space-y-1.5">
              <label className="block font-bold text-slate-800 dark:text-slate-200">Voice</label>
              <div className="flex items-center gap-2">
                <select
                  disabled={!canEdit}
                  value={fields.voice}
                  onChange={(e) => onUpdateField('voice', e.target.value)}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-xs focus:border-teal-500 focus:outline-none disabled:opacity-60"
                >
                  {availableSpeakers.map((s) => (
                    <option key={s.id} value={s.id}>{s.label || s.id}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={Boolean(playingPreview)}
                  onClick={() => onPlayVoiceSample?.('', 'voice')}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/60 px-3 py-2.5 font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-100"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  {playingPreview === 'voice' ? 'Playing...' : 'Preview'}
                </button>
              </div>
            </div>

            {/* Language */}
            <div className="space-y-1.5">
              <label className="block font-bold text-slate-800 dark:text-slate-200">Language</label>
              <select
                disabled={!canEdit}
                value={fields.primaryLanguage}
                onChange={(e) => onUpdateField('primaryLanguage', e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-xs focus:border-teal-500 focus:outline-none disabled:opacity-60"
              >
                <option value="hi-IN">Hindi / Hinglish</option>
                <option value="en-IN">Indian English</option>
                <option value="en-hi">Hindi / Hinglish (Bilingual)</option>
              </select>
            </div>

            {/* Speaking Speed */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-bold text-slate-800 dark:text-slate-200">Speaking Speed</label>
                <span className="font-semibold text-teal-700 dark:text-teal-300">{Number(fields.voicePace || 1.03).toFixed(2)}x</span>
              </div>
              <div className="flex items-center gap-1.5">
                {[
                  { label: 'Calm', value: 0.95 },
                  { label: 'Natural', value: 1.03 },
                  { label: 'Brisk', value: 1.08 }
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => onUpdateField('voicePace', preset.value)}
                    className={`flex-1 rounded-xl border px-2 py-2.5 text-[11px] font-semibold transition ${
                      Math.abs(Number(fields.voicePace) - preset.value) < 0.02
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-200'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Natural Conversation Behaviour Summary */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 text-[11px] text-slate-600 dark:text-slate-300 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <div><strong className="text-slate-800 dark:text-slate-100">Response Length:</strong> Short, natural turns (1–3 sentences)</div>
            <div><strong className="text-slate-800 dark:text-slate-100">Interruptions:</strong> Stops speaking immediately when caller speaks</div>
            <div><strong className="text-slate-800 dark:text-slate-100">Memory:</strong> Avoids repeating questions already answered</div>
            <div><strong className="text-slate-800 dark:text-slate-100">Opt-out &amp; Exit:</strong> Respects caller requests to end the call</div>
          </div>
        </div>
      </Card>

      {/* Brand Pronunciation Dictionary */}
      <Card>
        <CardHeader
          title="Brand Pronunciation Dictionary"
          subtitle="Ensure brand and project names are spoken accurately on every Hindi, Hinglish, and English call."
        />

        <div className="p-5 space-y-4 text-xs">

          {hasForbiddenPronunciation && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-rose-900 font-semibold">
              Forbidden phrase &ldquo;एम दो डब्ल्यू&rdquo; detected. Remove it.
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {(fields.customPronunciations || []).map((row, idx) => {
              const isLocked = false;
              return (
                <div key={idx} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-2.5 flex items-center gap-2">
                  <input
                    readOnly={!canEdit || isLocked}
                    value={row.term}
                    onChange={(e) => {
                      const next = [...fields.customPronunciations];
                      next[idx] = { ...next[idx], term: e.target.value };
                      onUpdateField('customPronunciations', next);
                    }}
                    className="w-28 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-2 py-1 text-[11px] font-semibold"
                  />
                  <span className="text-slate-400">→</span>
                  <input
                    readOnly={!canEdit || isLocked}
                    value={row.spoken}
                    onChange={(e) => {
                      const next = [...fields.customPronunciations];
                      next[idx] = { ...next[idx], spoken: e.target.value };
                      onUpdateField('customPronunciations', next);
                    }}
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
                  />
                  {canEdit && !isLocked && (
                    <button
                      type="button"
                      onClick={() => onUpdateField('customPronunciations', fields.customPronunciations.filter((_, i) => i !== idx))}
                      className="p-1 text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {canEdit && (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-3 flex flex-col sm:flex-row items-center gap-2">
              <input
                value={newWord.term}
                onChange={(e) => setNewWord((p) => ({ ...p, term: e.target.value }))}
                placeholder="Written word (e.g., a brand or product name)"
                className="w-full sm:w-48 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
              />
              <input
                value={newWord.spoken}
                onChange={(e) => setNewWord((p) => ({ ...p, spoken: e.target.value }))}
                placeholder="How to pronounce (e.g., बंबोरा)"
                className="flex-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={!newWord.term.trim() || !newWord.spoken.trim()}
                onClick={() => {
                  onUpdateField('customPronunciations', [
                    ...(fields.customPronunciations || []),
                    { term: newWord.term.trim(), spoken: newWord.spoken.trim() }
                  ]);
                  setNewWord({ term: '', spoken: '' });
                }}
                className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" /> Add Word
              </button>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
