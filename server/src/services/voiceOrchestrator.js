import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { buildAgentSystemPrompt } from '../prompt.js';
import {
  analyzeTranscriptWithSarvam,
  createRealtimeSttSocket,
  createStreamingTtsSocket,
  streamChatCompletion,
  synthesizeSpeechRest
} from './sarvam.js';
import { getCompanyQualification } from './qualification.js';
import { activeApproved, isStale } from './scriptEngine.js';
import { profileCompleteness } from './companyProfile.js';
import { DEFAULT_COMPANY_ID, runInCompany } from '../db/companies.js';
import { companyAllowed, companyRoleForUser, sessionIsCurrent, verifyCrmToken } from '../middleware/auth.js';
import { assertWorkspaceOperation } from './platformPolicy.js';
import { providerConfigForStore } from './customerAccounts.js';
import {
  applyPronunciationsToSpeechText,
  resolveAgentPronunciations,
  sanitizeTextForSpeech
} from '../utils/pronunciations.js';

const MAX_HISTORY = 16;

function sendWs(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function splitReadySentences(buffer) {
  const sentences = [];
  let remaining = buffer;
  // Split at sentence punctuation followed by whitespace (Hindi danda । or ASCII . ! ?)
  const pattern = /^([\s\S]{18,}?[.!?।\n])(?:\s+|$)/;
  while (true) {
    const match = remaining.match(pattern);
    if (!match) break;
    const chunk = match[1].trim();
    if (chunk) sentences.push(chunk);
    remaining = remaining.slice(match[0].length);
  }
  return { sentences, remaining };
}

export function attachVoiceWebSocketServer({ httpServer, config, store }) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/voice' });

  wss.on('connection', (clientWs, req) => {
    let session = null;
    let closed = false;
    let activeConfig = config;

    const cleanupTimers = () => {
      if (!session) return;
      if (session.maxDurationTimer) clearTimeout(session.maxDurationTimer);
      if (session.silenceTimer) clearTimeout(session.silenceTimer);
    };

    const closeUpstreamSockets = () => {
      if (!session) return;
      if (session.activeTurnAbort) {
        session.activeTurnAbort.abort();
        session.activeTurnAbort = null;
      }
      if (session.ttsSocket) {
        try { session.ttsSocket.close(); } catch { /* ignore */ }
        session.ttsSocket = null;
      }
      if (session.sttSocket) {
        try {
          session.sttSocket.sendRealtimeEnd?.({ event: 'end' });
        } catch { /* ignore */ }
        try { session.sttSocket.close(); } catch { /* ignore */ }
        session.sttSocket = null;
      }
    };

    const setState = (nextState) => {
      if (!session || closed) return;
      session.state = nextState;
      sendWs(clientWs, { type: 'state', state: nextState });
    };

    const resetSilenceTimer = () => {
      if (!session || closed) return;
      if (session.silenceTimer) clearTimeout(session.silenceTimer);
      const timeoutMs = Math.max(5, Number(session.agent?.silenceTimeoutSeconds || 12)) * 1000;
      session.silenceTimer = setTimeout(() => {
        if (!session || closed || session.state !== 'listening') return;
        const maxPrompts = Number(session.agent?.maxSilencePrompts ?? 2);
        if (session.silencePromptsSent >= maxPrompts) {
          sendWs(clientWs, { type: 'info', message: 'Call ended after customer silence timeout.' });
          void finalizeSession('completed', 'silence_timeout');
          return;
        }
        session.silencePromptsSent += 1;
        const defaultNudges = [
          'Ji, kya aap meri aawaz sun pa rahe hain?',
          `Aap aaram se bataiye, main sun rahi hoon — kya ${session.agent?.business || 'hamari company'} ke baare mein koi khaas sawaal hai?`
        ];
        const configuredNudges = Array.isArray(session.agent?.silenceNudgeMessages)
          ? session.agent.silenceNudgeMessages.filter((item) => typeof item === 'string' && item.trim())
          : [];
        const pool = configuredNudges.length > 0 ? configuredNudges : defaultNudges;
        const nudge = pool[(session.silencePromptsSent - 1) % pool.length] || defaultNudges[0];
        void speakTextOnly(nudge, session.agent?.primaryLanguage || 'hi-IN');
      }, timeoutMs);
    };

    const cancelActiveAiTurn = (reason = 'barge_in') => {
      if (!session) return;
      session.turnSeq += 1;
      if (session.activeTurnAbort) {
        session.activeTurnAbort.abort();
        session.activeTurnAbort = null;
      }
      if (session.ttsSocket) {
        try { session.ttsSocket.close(); } catch { /* ignore */ }
        session.ttsSocket = null;
      }
      sendWs(clientWs, { type: 'tts.cancel', reason, turnId: session.turnSeq });
    };

    const streamTtsForTurn = async (turnId, languageCode) => {
      const { socket, resolved, meta } = await createStreamingTtsSocket({
        apiKey: activeConfig.sarvamApiKey,
        model: session.agent?.ttsModel || activeConfig.sarvamTtsModel,
        languageCode,
        speaker: session.agent?.voice || activeConfig.sarvamTtsSpeaker,
        pace: session.agent?.voicePace || 1.03
      });

      session.ttsSocket = socket;
      let audioChunkCount = 0;

      const completionPromise = new Promise((resolveDone) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          resolveDone(err || null);
        };

        socket.on('message', (msg) => {
          if (closed || !session || session.turnSeq !== turnId) {
            finish();
            return;
          }
          if (msg?.type === 'audio' && msg?.data?.audio) {
            audioChunkCount += 1;
            if (audioChunkCount === 1 && session.state !== 'speaking') {
              setState('speaking');
            }
            sendWs(clientWs, {
              type: 'tts.audio',
              turnId,
              audio: msg.data.audio,
              contentType: msg.data.content_type || 'audio/mp3'
            });
          } else if (msg?.type === 'event' && msg?.data?.event_type === 'final') {
            finish();
          } else if (msg?.type === 'error') {
            finish(new Error(msg?.data?.message || 'Sarvam TTS streaming error.'));
          }
        });

        socket.on('error', (err) => finish(err));
        socket.on('close', () => finish());
      });

      await socket.waitForOpen();
      if (closed || !session || session.turnSeq !== turnId) {
        try { socket.close(); } catch { /* ignore */ }
        return null;
      }

      const streamConfig = {
        language_code: languageCode,
        speaker: resolved.speaker,
        pace: Number(session.agent?.voicePace || meta?.capabilities?.defaultPace || 1.03),
        speech_sample_rate: 22050,
        output_audio_codec: 'mp3',
        output_audio_bitrate: '128k',
        min_buffer_size: 35,
        max_chunk_length: 140
      };
      if (meta?.capabilities?.supportsTemperature) {
        streamConfig.temperature = meta.capabilities.defaultTemperature || 0.6;
      }
      if (meta?.capabilities?.supportsPitch && Number.isFinite(Number(session.agent?.voicePitch))) {
        streamConfig.pitch = Math.min(0.75, Math.max(-0.75, Number(session.agent.voicePitch)));
      }
      if (meta?.capabilities?.supportsLoudness && Number.isFinite(Number(session.agent?.voiceLoudness))) {
        streamConfig.loudness = Math.min(3.0, Math.max(0.3, Number(session.agent.voiceLoudness)));
      }

      socket.configureConnection({
        type: 'config',
        data: streamConfig
      });

      return {
        sendChunk: (text) => {
          if (!closed && session && session.turnSeq === turnId) {
            const cleaned = sanitizeTextForSpeech(text);
            if (!cleaned) return;
            const spokenText = applyPronunciationsToSpeechText(cleaned, {
              languageCode,
              pronunciations: resolveAgentPronunciations(session.agent?.pronunciations)
            });
            if (spokenText) socket.convert(spokenText);
          }
        },
        flushAndWait: async () => {
          if (!closed && session && session.turnSeq === turnId) {
            socket.flush();
          }
          await Promise.race([
            completionPromise,
            new Promise((r) => setTimeout(r, 15_000))
          ]);
          try { socket.close(); } catch { /* ignore */ }
          if (session && session.ttsSocket === socket) session.ttsSocket = null;
        },
        getAudioChunkCount: () => audioChunkCount
      };
    };

    const speakTextOnly = async (text, languageCode = 'hi-IN') => {
      if (!session || closed || !activeConfig.sarvamApiKey) return;
      const turnId = ++session.turnSeq;
      const turnStart = Date.now();
      session.turns.push({
        speaker: 'assistant',
        text,
        timestamp: new Date().toISOString(),
        latencyMs: 0,
        language: languageCode
      });
      session.history.push({ role: 'assistant', content: text });
      sendWs(clientWs, { type: 'ai.text', turnId, text, final: true, latencyMs: 0 });
      setState('speaking');

      try {
        const tts = await streamTtsForTurn(turnId, languageCode);
        if (tts) {
          tts.sendChunk(text);
          await tts.flushAndWait();
          if (tts.getAudioChunkCount() === 0 && !closed && session?.turnSeq === turnId) {
            // REST fallback if WS yielded no chunks
            const rest = await synthesizeSpeechRest({
              apiKey: activeConfig.sarvamApiKey,
              text,
              languageCode,
              speaker: session.agent?.voice || activeConfig.sarvamTtsSpeaker,
              model: session.agent?.ttsModel || activeConfig.sarvamTtsModel,
              pace: session.agent?.voicePace || 1.03,
              pitch: session.agent?.voicePitch,
              loudness: session.agent?.voiceLoudness,
              pronunciations: resolveAgentPronunciations(session.agent?.pronunciations)
            });
            if (rest.audioBase64) {
              sendWs(clientWs, { type: 'tts.audio', turnId, audio: rest.audioBase64, contentType: rest.contentType });
            }
          }
        }
      } catch (err) {
        sendWs(clientWs, { type: 'warning', message: `TTS playback warning: ${err.message}` });
      } finally {
        if (!closed && session && session.turnSeq === turnId) {
          sendWs(clientWs, { type: 'tts.done', turnId, durationMs: Date.now() - turnStart });
          setState('listening');
          resetSilenceTimer();
        }
      }
    };

    const handleUserTurn = async (userText, detectedLanguage = '') => {
      const cleaned = String(userText || '').trim();
      if (!cleaned || !session || closed) return;

      session.silencePromptsSent = 0;
      if (session.silenceTimer) clearTimeout(session.silenceTimer);

      // Cancel any stale AI generation before starting new turn
      cancelActiveAiTurn('new_user_turn');
      const turnId = session.turnSeq;
      const turnStart = Date.now();
      const abortController = new AbortController();
      session.activeTurnAbort = abortController;

      session.turns.push({
        speaker: 'user',
        text: cleaned,
        timestamp: new Date().toISOString(),
        latencyMs: null,
        language: detectedLanguage
      });
      session.history.push({ role: 'user', content: cleaned });
      if (session.history.length > MAX_HISTORY) {
        session.history = session.history.slice(-MAX_HISTORY);
      }

      setState('thinking');

      const ttsLang = detectedLanguage && ['hi-IN', 'en-IN', 'bn-IN', 'gu-IN', 'kn-IN', 'ml-IN', 'mr-IN', 'pa-IN', 'ta-IN', 'te-IN'].includes(detectedLanguage)
        ? detectedLanguage
        : (session.agent?.primaryLanguage || 'hi-IN');

      let ttsHandle = null;
      let ttsInitPromise = streamTtsForTurn(turnId, ttsLang).catch((err) => {
        sendWs(clientWs, { type: 'warning', message: `Streaming TTS init failed: ${err.message}` });
        return null;
      });

      let sentenceBuffer = '';
      let firstTokenAt = null;
      let streamedAnyTts = false;

      try {
        const llmRes = await streamChatCompletion({
          apiKey: activeConfig.sarvamApiKey,
          model: activeConfig.sarvamChatModel,
          messages: [
            { role: 'system', content: session.systemPrompt },
            ...session.history
          ],
          temperature: 0.5,
          maxTokens: 260,
          signal: abortController.signal,
          onDelta: async (delta) => {
            if (closed || !session || session.turnSeq !== turnId) return;
            if (!firstTokenAt) firstTokenAt = Date.now();
            sendWs(clientWs, { type: 'ai.delta', turnId, delta });
            sentenceBuffer += delta;
            const { sentences, remaining } = splitReadySentences(sentenceBuffer);
            if (sentences.length > 0) {
              sentenceBuffer = remaining;
              if (!ttsHandle) ttsHandle = await ttsInitPromise;
              if (ttsHandle && session.turnSeq === turnId) {
                for (const s of sentences) {
                  streamedAnyTts = true;
                  ttsHandle.sendChunk(s);
                }
              }
            }
          }
        });

        if (closed || !session || session.turnSeq !== turnId) return;

        const reply = llmRes.reply || sentenceBuffer.trim();
        const latencyMs = firstTokenAt ? firstTokenAt - turnStart : Date.now() - turnStart;
        session.latencies.push(latencyMs);

        session.history.push({ role: 'assistant', content: reply });
        session.turns.push({
          speaker: 'assistant',
          text: reply,
          timestamp: new Date().toISOString(),
          latencyMs,
          language: ttsLang
        });

        sendWs(clientWs, { type: 'ai.text', turnId, text: reply, final: true, latencyMs });

        if (!ttsHandle) ttsHandle = await ttsInitPromise;
        const tail = sentenceBuffer.trim();
        if (ttsHandle && session.turnSeq === turnId) {
          if (tail) {
            streamedAnyTts = true;
            ttsHandle.sendChunk(tail);
          } else if (!streamedAnyTts && reply) {
            streamedAnyTts = true;
            ttsHandle.sendChunk(reply);
          }
          await ttsHandle.flushAndWait();
        }

        // If streaming TTS returned zero audio chunks, synthesize cleanly via REST TTS
        if ((!ttsHandle || ttsHandle.getAudioChunkCount() === 0) && reply && session.turnSeq === turnId) {
          const rest = await synthesizeSpeechRest({
            apiKey: activeConfig.sarvamApiKey,
            text: reply,
            languageCode: ttsLang,
            speaker: session.agent?.voice || activeConfig.sarvamTtsSpeaker,
            model: session.agent?.ttsModel || activeConfig.sarvamTtsModel,
            pace: session.agent?.voicePace || 1.03,
            pitch: session.agent?.voicePitch,
            loudness: session.agent?.voiceLoudness,
            pronunciations: resolveAgentPronunciations(session.agent?.pronunciations)
          });
          if (rest.audioBase64 && session.turnSeq === turnId) {
            setState('speaking');
            sendWs(clientWs, { type: 'tts.audio', turnId, audio: rest.audioBase64, contentType: rest.contentType });
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError' && session?.turnSeq === turnId) {
          sendWs(clientWs, { type: 'error', code: 'VOICE_TURN_ERROR', message: err.message });
        }
      } finally {
        if (session && session.activeTurnAbort === abortController) {
          session.activeTurnAbort = null;
        }
        if (!closed && session && session.turnSeq === turnId) {
          sendWs(clientWs, { type: 'tts.done', turnId });
          setState('listening');
          resetSilenceTimer();
        }
      }
    };

    const finalizeSession = async (status = 'completed', failureReason = '') => {
      if (!session || session.finalized) return;
      session.finalized = true;
      cleanupTimers();
      closeUpstreamSockets();

      const executeFinalize = async () => {
        const endedAt = new Date().toISOString();
        const durationSeconds = Math.max(1, Math.round((Date.now() - session.startedMs) / 1000));
        const avgLatency = session.latencies.length
          ? Math.round(session.latencies.reduce((a, b) => a + b, 0) / session.latencies.length)
          : 0;
        const transcriptText = session.turns
          .map((t) => `${t.speaker === 'assistant' ? 'AI' : 'Customer'}: ${t.text}`)
          .join('\n');

        let analysis = null;

        if (transcriptText.length >= 10 && session.turns.some((t) => t.speaker === 'user')) {
          if (activeConfig.sarvamApiKey) {
            try {
              const qualCtx = getCompanyQualification({ store });
              analysis = await analyzeTranscriptWithSarvam({
                apiKey: activeConfig.sarvamApiKey,
                model: activeConfig.sarvamAnalysisModel,
                transcript: transcriptText,
                direction: session.direction,
                call_id: session.callId,
                duration_seconds: durationSeconds,
                qualificationFields: qualCtx.fields,
                companyName: qualCtx.companyName,
                industry: qualCtx.industry
              });
            } catch { /* Voice practice stays available when optional analysis fails. */ }
          }
        }

        // Browser microphone sessions are practice only. Keep their result in the
        // connected browser session; never create CRM records or workflow events.
        const call = {
          callId: session.callId,
          agentId: session.agent?.agentId || '',
          agentName: session.agent?.name || `${session.agent?.business || 'Company'} AI Agent`,
          direction: session.direction,
          channel: 'browser_mic',
          status,
          startedAt: session.startedAt,
          endedAt,
          durationSeconds,
          aiSummary: analysis?.summary || (session.turns.length ? 'Practice conversation completed.' : 'Practice conversation ended before a transcript was available.'),
          interestClassification: analysis?.interest_level || 'UNKNOWN',
          failureReason,
          avgResponseLatencyMs: avgLatency,
          ephemeral: true
        };

        sendWs(clientWs, { type: 'session.ended', call, analysis, persisted: false });
        setState('idle');
      };

      return runInCompany(session.companyId || DEFAULT_COMPANY_ID, executeFinalize);
    };

    const startSession = async (msg) => {
      if (session) return;

      // Authenticate WebSocket session and enforce server-side company access
      let jwtPayload = null;
      if (config.isProd || !config.allowDevAuth || msg.token) {
        try {
          if (!msg.token) throw new Error('Authentication token required.');
          jwtPayload = verifyCrmToken(msg.token, config);
        } catch (err) {
          sendWs(clientWs, { type: 'error', code: 'UNAUTHORIZED', message: err.message || 'Invalid token.' });
          clientWs.close(4401, 'Unauthorized');
          return;
        }
      }

      let resolvedCompanyId = DEFAULT_COMPANY_ID;
      let workspaceRole = '';
      if (store.registry) {
        await store.registry.refresh?.().catch(() => {});
        const requested = String(msg.companyId || '').trim();
        if (requested) {
          if (!store.registry.get(requested)) {
            sendWs(clientWs, { type: 'error', code: 'COMPANY_NOT_FOUND', message: 'Selected company workspace not found.' });
            return;
          }
          if (store.registry.isArchived?.(requested)) {
            sendWs(clientWs, { type: 'error', code: 'COMPANY_READ_ONLY', message: 'Historical archive workspaces cannot start voice sessions.' });
            clientWs.close(4403, 'Read-only archive');
            return;
          }
          resolvedCompanyId = requested;
        }
        if (jwtPayload?.sub) {
          const userRecord = await (store.findCurrentUserById || store.findUserById)?.(jwtPayload.sub).catch(() => null);
          const localDevIdentity = !config.isProd && config.allowDevAuth && jwtPayload.sub === 'usr-local-dev';
          if (!userRecord && !localDevIdentity && config.nodeEnv !== 'test' && !config.isTest) {
            sendWs(clientWs, { type: 'error', code: 'UNAUTHORIZED', message: 'This account is no longer available. Sign in again.' });
            clientWs.close(4401, 'Unauthorized');
            return;
          }
          if (userRecord && (['suspended', 'invited'].includes(userRecord.status) || !sessionIsCurrent(userRecord, jwtPayload))) {
            sendWs(clientWs, { type: 'error', code: 'SESSION_REVOKED', message: 'This account or session is inactive.' });
            clientWs.close(4401, 'Invalid session');
            return;
          }
          const role = userRecord?.role || jwtPayload.role || 'agent';
          const resolvedCompany = store.registry?.getRecord(resolvedCompanyId);
          const isPlatformAdmin = userRecord?.platformRole === 'master_admin'
            || config.masterAdminUserIds?.includes(userRecord?.userId);
          if (!companyAllowed(userRecord, role, resolvedCompanyId, resolvedCompany?.accountId || '', isPlatformAdmin)) {
            sendWs(clientWs, { type: 'error', code: 'COMPANY_FORBIDDEN', message: 'You do not have access to this company.' });
            clientWs.close(4403, 'Forbidden');
            return;
          }
          workspaceRole = companyRoleForUser(userRecord, role, resolvedCompanyId, resolvedCompany?.accountId || '', isPlatformAdmin);
        }
        try {
          if (workspaceRole === 'viewer') throw Object.assign(new Error('Viewer access is read-only.'), { code: 'ROLE_FORBIDDEN' });
          assertWorkspaceOperation(await store.registry.platformPolicy(resolvedCompanyId, workspaceRole), 'aiCalling');
        } catch (error) {
          sendWs(clientWs, { type: 'error', code: error.code, message: error.message });
          clientWs.close(4403, 'Workspace calling unavailable');
          return;
        }
      }

      activeConfig = await runInCompany(resolvedCompanyId, () => providerConfigForStore(store, config));
      if (!activeConfig.sarvamApiKey) {
        sendWs(clientWs, {
          type: 'error',
          code: 'SARVAM_KEY_MISSING',
          message: 'This customer account has no Sarvam model API key configured. Ask its account administrator to configure one.'
        });
        return;
      }

      const companyRecord = store.registry?.getRecord(resolvedCompanyId) || null;
      let approvedScript = null;
      const legacyProfile = companyRecord?.profile || {};
      const legacyDefaultBeforeMigration = companyRecord?.companyId === 'company-m2w'
        && !legacyProfile.initialized?.legacyArchivedAt
        && !legacyProfile.description
        && !legacyProfile.industry
        && !(legacyProfile.services || []).length
        && !(legacyProfile.products || []).length;
      if (companyRecord && !legacyDefaultBeforeMigration) {
        const completeness = profileCompleteness(companyRecord.profile || {});
        if (!completeness.complete) {
          sendWs(clientWs, { type: 'error', code: 'COMPANY_PROFILE_INCOMPLETE', message: `Complete the company profile first: ${completeness.missing.join('; ')}.` });
          clientWs.close(4409, 'Company profile incomplete');
          return;
        }
        approvedScript = activeApproved(companyRecord.scripts);
        if (!approvedScript) {
          sendWs(clientWs, { type: 'error', code: 'COMPANY_SCRIPT_NOT_APPROVED', message: 'This company needs an approved AI script before a voice session can start.' });
          clientWs.close(4409, 'Company script not approved');
          return;
        }
        if (isStale(approvedScript, companyRecord, companyRecord.profile || {}, companyRecord.profile?.objectives || [])) {
          sendWs(clientWs, { type: 'error', code: 'COMPANY_SCRIPT_STALE', message: 'The approved script is out of date. Review and approve the current company draft first.' });
          clientWs.close(4409, 'Company script stale');
          return;
        }
      }
      const loaded = await runInCompany(resolvedCompanyId, async () => {
        const agents = (await store.listAgents()) || [];
        const requestedAgentId = String(msg.agentId || '').trim();
        const agent = requestedAgentId
          ? agents.find((item) => item.agentId === requestedAgentId && item.active !== false)
          : agents.find((item) => item.active !== false && item.isDefault) || agents.find((item) => item.active !== false);
        return { agent, knowledge: await store.listKnowledge() };
      });
      if (!loaded.agent) {
        sendWs(clientWs, { type: 'error', code: 'COMPANY_AGENT_UNAVAILABLE', message: 'The selected AI agent is not available in this company workspace.' });
        clientWs.close(4409, 'Company agent unavailable');
        return;
      }
      const approvedKnowledge = (loaded.knowledge || []).filter((item) => item.verificationStatus === 'verified' && item.allowedToStateOnCall === true);
      const agent = approvedScript?.agentFields
        ? { ...loaded.agent, ...approvedScript.agentFields, agentId: loaded.agent.agentId, business: companyRecord.name, assistantName: companyRecord.agentName }
        : loaded.agent;
      const knowledge = approvedKnowledge;
      const direction = msg.direction === 'outbound' ? 'outbound' : 'inbound';
      const callId = `voice-${randomUUID().slice(0, 10)}`;

      session = {
        callId,
        companyId: resolvedCompanyId,
        agent,
        direction,
        leadId: msg.leadId || '',
        callerPhone: msg.callerPhone || '',
        systemPrompt: buildAgentSystemPrompt(agent, knowledge, { direction }),
        startedAt: new Date().toISOString(),
        startedMs: Date.now(),
        turns: [],
        history: [],
        latencies: [],
        turnSeq: 0,
        activeTurnAbort: null,
        ttsSocket: null,
        sttSocket: null,
        sttReady: false,
        pendingAudioFrames: [],
        silencePromptsSent: 0,
        state: 'connecting',
        finalized: false
      };

      const maxMs = Math.max(30, Number(agent?.maxDurationSeconds || 420)) * 1000;
      session.maxDurationTimer = setTimeout(() => {
        sendWs(clientWs, { type: 'info', message: 'Maximum configured call duration reached.' });
        void finalizeSession('completed', 'max_duration_reached');
      }, maxMs);

      sendWs(clientWs, {
        type: 'session.started',
        callId,
        agent: {
          agentId: agent?.agentId,
          name: agent?.name,
          voice: agent?.voice,
          ttsModel: agent?.ttsModel
        }
      });

      // Connect Sarvam Realtime STT socket
      try {
        const sttLang = msg.languageCode || (agent?.primaryLanguage === 'en-IN' ? 'en-IN' : 'auto');
        const sttSocket = await createRealtimeSttSocket({
          apiKey: activeConfig.sarvamApiKey,
          languageCode: sttLang,
          model: activeConfig.sarvamSttModel,
          mode: 'codemix',
          sampleRate: 16000,
          silenceDurationMs: Number(agent?.silenceDetectionMs) || 850,
          minSpeechDurationMs: Number(agent?.minSpeechDurationMs) || 180
        });
        session.sttSocket = sttSocket;

        const allowInterruption = agent?.interruptionEnabled !== false;
        const sensitivity = agent?.interruptionSensitivity || 'medium';
        const bargeInMinChars = sensitivity === 'high' ? 2 : sensitivity === 'low' ? 8 : 4;

        sttSocket.on('open', () => {
          if (!session || closed) return;
          session.sttReady = true;
          while (session.pendingAudioFrames.length > 0) {
            const audio = session.pendingAudioFrames.shift();
            try { sttSocket.sendRealtimeAudioInput({ event: 'audio_input', audio }); } catch { /* ignore */ }
          }
        });

        sttSocket.on('message', (event) => {
          if (!session || closed) return;
          if (event.event === 'vad.speech_start') {
            sendWs(clientWs, { type: 'vad', active: true });
            if (
              allowInterruption &&
              sensitivity !== 'low' &&
              (session.state === 'speaking' || session.state === 'thinking')
            ) {
              cancelActiveAiTurn('vad_barge_in');
              setState('listening');
            }
          } else if (event.event === 'vad.speech_end') {
            sendWs(clientWs, { type: 'vad', active: false });
          } else if (event.event === 'transcript.partial') {
            sendWs(clientWs, {
              type: 'stt.partial',
              text: event.text || '',
              language: event.language || '',
              utteranceIdx: event.utterance_idx
            });
            if (
              allowInterruption &&
              (event.text || '').trim().length >= bargeInMinChars &&
              session.state === 'speaking'
            ) {
              cancelActiveAiTurn('partial_barge_in');
              setState('listening');
            }
          } else if (event.event === 'transcript.final') {
            const text = (event.text || '').trim();
            sendWs(clientWs, {
              type: 'stt.final',
              text,
              language: event.language || '',
              utteranceIdx: event.utterance_idx
            });
            if (text) {
              void handleUserTurn(text, event.language || '');
            }
          } else if (event.event === 'error') {
            sendWs(clientWs, {
              type: 'error',
              code: event.code || 'SARVAM_STT_ERROR',
              message: event.message || 'Sarvam STT error'
            });
          }
        });

        sttSocket.on('error', (err) => {
          if (!closed) {
            sendWs(clientWs, { type: 'error', code: 'SARVAM_STT_SOCKET', message: err.message || 'STT stream failed.' });
          }
        });
      } catch (err) {
        sendWs(clientWs, { type: 'error', code: 'SARVAM_STT_CONNECT', message: err.message });
      }

      // Speak initial greeting immediately via Sarvam Bulbul TTS
      const greeting = direction === 'outbound'
        ? (agent?.outboundGreeting || agent?.inboundGreeting)
        : (agent?.inboundGreeting || `Namaste! ${agent?.business || 'hamari company'} mein aapka swagat hai. Main aapki kya help kar sakti hoon?`);

      await speakTextOnly(greeting, agent?.primaryLanguage === 'en-IN' ? 'en-IN' : 'hi-IN');
    };

    clientWs.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'start') {
        void startSession(msg);
      } else if (msg.type === 'audio_chunk' && session && !session.finalized) {
        if (typeof msg.audio !== 'string' || !msg.audio) return;
        if (session.sttSocket && session.sttReady) {
          try {
            session.sttSocket.sendRealtimeAudioInput({ event: 'audio_input', audio: msg.audio });
          } catch { /* ignore transient send after close */ }
        } else if (session.pendingAudioFrames.length < 40) {
          session.pendingAudioFrames.push(msg.audio);
        }
      } else if (msg.type === 'flush_stt' && session?.sttSocket && session.sttReady) {
        try { session.sttSocket.sendRealtimeFlush({ event: 'flush' }); } catch { /* ignore */ }
      } else if (msg.type === 'user_text' && session && !session.finalized) {
        void handleUserTurn(msg.text, msg.language || '');
      } else if (msg.type === 'interrupt' && session && !session.finalized) {
        cancelActiveAiTurn('manual_interrupt');
        setState('listening');
      } else if (msg.type === 'stop') {
        void finalizeSession('completed', '');
      }
    });

    clientWs.on('close', () => {
      closed = true;
      void finalizeSession('completed', session?.finalized ? '' : 'client_disconnected');
    });
  });

  return wss;
}

