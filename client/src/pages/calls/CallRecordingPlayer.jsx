import { useEffect, useId, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2
} from 'lucide-react';
import { apiRawFetch } from '../../lib/api.js';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];
const AUDIO_EVENT_NAME = 'm2w-call-audio-play';

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export default function CallRecordingPlayer({
  url,
  downloadUrl = '',
  filename = 'call-recording.wav',
  knownDuration = 0,
  canDownload = true,
  compact = false,
  label = 'Play Recording'
}) {
  const playerId = useId();
  const audioRef = useRef(null);
  const [blobUrl, setBlobUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Number(knownDuration) || 0);
  const [speed, setSpeed] = useState(1);
  const [error, setError] = useState('');

  // Revoke object URL cleanly on unmount or URL change
  useEffect(() => () => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }, [blobUrl]);

  useEffect(() => {
    setBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return '';
    });
    setPlaying(false);
    setCurrentTime(0);
    setDuration(Number(knownDuration) || 0);
    setError('');
  }, [url, knownDuration]);

  // Ensure only ONE recording plays across the entire application at any time
  useEffect(() => {
    const onOtherPlay = (e) => {
      if (e.detail?.playerId !== playerId && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setPlaying(false);
      }
    };
    window.addEventListener(AUDIO_EVENT_NAME, onOtherPlay);
    return () => window.removeEventListener(AUDIO_EVENT_NAME, onOtherPlay);
  }, [playerId]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed, blobUrl]);

  const fetchAudioBlob = async (targetUrl) => {
    const res = await apiRawFetch(targetUrl);
    if (!res.ok) {
      const msg = await res.json().catch(() => ({}));
      if (res.status === 403) {
        throw new Error(msg.error || 'Recording playback is restricted by customer consent or access permissions.');
      }
      if (res.status === 404) {
        throw new Error(msg.error || 'Recording audio file is no longer available.');
      }
      throw new Error(msg.error || 'Unable to load call recording right now.');
    }
    return res.blob();
  };

  const ensureLoadedAndPlay = async () => {
    setError('');
    if (blobUrl && audioRef.current) {
      if (audioRef.current.paused) {
        window.dispatchEvent(new CustomEvent(AUDIO_EVENT_NAME, { detail: { playerId } }));
        try {
          await audioRef.current.play();
          setPlaying(true);
        } catch {
          setError('Browser blocked audio playback. Click Play again.');
        }
      } else {
        audioRef.current.pause();
        setPlaying(false);
      }
      return;
    }

    if (!url) {
      setError('Recording audio is not available for this call.');
      return;
    }
    setLoading(true);
    try {
      const blob = await fetchAudioBlob(url);
      const nextUrl = URL.createObjectURL(blob);
      setBlobUrl(nextUrl);
      window.dispatchEvent(new CustomEvent(AUDIO_EVENT_NAME, { detail: { playerId } }));
      // Audio element auto-plays via onCanPlay/effect below
      requestAnimationFrame(async () => {
        if (audioRef.current) {
          audioRef.current.playbackRate = speed;
          try {
            await audioRef.current.play();
            setPlaying(true);
          } catch {
            setPlaying(false);
          }
        }
      });
    } catch (err) {
      setError(err?.message || 'Network error while loading audio.');
    } finally {
      setLoading(false);
    }
  };

  const seekBy = (deltaSeconds) => {
    const el = audioRef.current;
    if (!el) return;
    const maxDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
    const next = Math.max(0, Math.min(maxDur || 0, el.currentTime + deltaSeconds));
    el.currentTime = next;
    setCurrentTime(next);
  };

  const handleRangeChange = (e) => {
    const val = Number(e.target.value);
    if (audioRef.current && Number.isFinite(val)) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
    }
  };

  const handleDownload = async () => {
    const target = downloadUrl || (url ? `${url}${url.includes('?') ? '&' : '?'}download=1` : '');
    if (!target) return;
    setDownloading(true);
    setError('');
    try {
      const blob = await fetchAudioBlob(target);
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(dlUrl);
    } catch (err) {
      setError(err?.message || 'Unable to download recording.');
    } finally {
      setDownloading(false);
    }
  };

  const totalDur = duration > 0 ? duration : 0;

  return (
    <div className={`rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 ${compact ? 'p-2.5' : 'p-4'} space-y-2.5`}>
      <audio
        ref={audioRef}
        src={blobUrl || undefined}
        preload="none"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        onError={() => {
          setPlaying(false);
          setError('Audio stream could not be played. Try reloading the recording.');
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        {/* Play / Pause */}
        <button
          type="button"
          onClick={ensureLoadedAndPlay}
          disabled={loading || !url}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-45 text-white text-xs font-semibold px-3 py-1.5 transition shrink-0"
          aria-label={playing ? 'Pause recording' : label}
        >
          {loading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : playing ? (
            <Pause className="w-3.5 h-3.5" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}
          {!compact && <span>{loading ? 'Loading…' : playing ? 'Pause' : blobUrl ? 'Play' : label}</span>}
        </button>

        {/* Seek -10s / +10s */}
        {blobUrl && (
          <div className="inline-flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => seekBy(-10)}
              title="Rewind 10 seconds"
              aria-label="Rewind 10 seconds"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => seekBy(10)}
              title="Forward 10 seconds"
              aria-label="Forward 10 seconds"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Progress Scrubber & Timestamps */}
        <div className="flex-1 min-w-[140px] flex items-center gap-2">
          <span className="text-[11px] font-mono text-slate-500 w-10 text-right shrink-0">
            {formatClock(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={totalDur || 100}
            step={0.1}
            value={blobUrl ? Math.min(currentTime, totalDur || 100) : 0}
            disabled={!blobUrl || totalDur <= 0}
            onChange={handleRangeChange}
            aria-label="Recording progress"
            className="flex-1 h-1.5 accent-teal-600 cursor-pointer disabled:opacity-40"
          />
          <span className="text-[11px] font-mono text-slate-500 w-10 shrink-0">
            {formatClock(totalDur)}
          </span>
        </div>

        {/* Playback Speed */}
        <select
          aria-label="Playback speed"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 shrink-0"
        >
          {SPEED_OPTIONS.map((sp) => (
            <option key={sp} value={sp}>{sp}x</option>
          ))}
        </select>

        {/* Download Recording */}
        {canDownload && url && (
          <button
            type="button"
            disabled={downloading}
            onClick={handleDownload}
            title="Download recording"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold px-2.5 py-1.5 shrink-0 disabled:opacity-50"
          >
            {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            {!compact && <span>Download</span>}
          </button>
        )}
      </div>

      {!blobUrl && !error && !compact && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <Volume2 className="w-3.5 h-3.5 text-teal-600" />
          <span>Click Play Recording to stream audio securely. Only one recording plays at a time.</span>
        </div>
      )}

      {error && (
        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">{error}</p>
      )}
    </div>
  );
}
