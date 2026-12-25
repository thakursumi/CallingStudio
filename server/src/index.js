import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { loadConfig, validateEnvironment } from './config/env.js';
import { createDataStore } from './db/store.js';
import { createCampaignQueueManager } from './services/queue.js';
import { startSamvaadPeriodicSync } from './services/samvaad.js';
import { startFollowUpScheduler } from './services/followUpScheduler.js';
import { startSarvamOAuthRefreshScheduler } from './services/sarvamMcpOAuth.js';
import { createApp } from './app.js';

const config = loadConfig();
const envReport = validateEnvironment(config);

for (const warning of envReport.warnings) {
  console.warn(`[ENV] ${warning}`);
}
if (!envReport.valid) {
  for (const error of envReport.errors) {
    console.error(`[ENV ERROR] ${error}`);
  }
  process.exit(1);
}

const store = await createDataStore(config, { deferInitialConnect: true });
const queueManager = await createCampaignQueueManager(config, store);
const { httpServer, scopedStore } = createApp({ config, store, queueManager });
// Wire the campaign auto-dialer worker to the company-aware store and start background pacing.
queueManager.startWorker({ store: scopedStore });
// The periodic provider sync must use the company-aware store, or every call lands in the default company.
const samvaadSyncHandle = startSamvaadPeriodicSync({ config, store: scopedStore });
const followUpSchedulerHandle = startFollowUpScheduler({ config, store: scopedStore });
const oauthRefreshHandle = startSarvamOAuthRefreshScheduler({ config, store: scopedStore });

const listenHost = !config.isProd && !process.env.HOST ? '::' : config.host;
httpServer.listen(config.port, listenHost, () => {
  console.log(JSON.stringify({
    level: 'info',
    event: 'server_listening',
    nodeEnv: config.nodeEnv,
    host: listenHost,
    port: config.port,
    corsOrigins: config.clientOrigins || [],
    sarvamConfigured: Boolean(config.sarvamApiKey),
    mongodbConfigured: Boolean(config.mongodbUri)
  }));
  console.log(`Calling Studio API available at http://localhost:${config.port} (and http://127.0.0.1:${config.port})`);
  console.log(`Storage: ${store.getMode().mode} | Queue: ${queueManager.getStatus().mode}`);
  console.log(config.sarvamApiKey ? 'Sarvam key configured' : 'Add SARVAM_API_KEY to server/.env');
  if (config.recordingStorageDriver === 'local' && config.recordingsDir) {
    fs.mkdir(config.recordingsDir, { recursive: true, mode: 0o700 })
      .then(() => fs.access(config.recordingsDir, fsConstants.R_OK | fsConstants.W_OK))
      .then(() => console.log(JSON.stringify({ level: 'info', event: 'recording_storage_ready', driver: 'local' })))
      .catch((err) => console.warn(JSON.stringify({ level: 'warn', event: 'recording_storage_unwritable', driver: 'local', message: err?.message || 'Directory unavailable' })));
  }
});

store.waitUntilReady?.().then(async (result) => {
  try {
    const credentialResult = await store.protectProviderCredentialsAtRest?.();
    if (credentialResult?.protected) {
      console.log(JSON.stringify({ level: 'info', event: 'provider_credentials_protected_at_rest' }));
    }
  } catch (err) {
    console.error(JSON.stringify({
      level: 'error',
      event: 'provider_credentials_protection_failed',
      message: err?.message || 'Stored provider credentials could not be protected.'
    }));
  }
  console.log(JSON.stringify({
    level: result?.ok ? 'info' : 'warn',
    event: 'storage_initialized',
    mode: store.getMode().mode,
    mongodbConnected: Boolean(result?.ok),
    error: result?.ok ? '' : (result?.error || '')
  }));
}).catch(() => {});

let shuttingDown = false;
const shutdown = async (signal = 'SIGTERM') => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ level: 'info', event: 'shutdown_started', signal }));
  const forceExitTimer = setTimeout(() => {
    console.error(JSON.stringify({ level: 'error', event: 'shutdown_timeout', signal }));
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref?.();

  try {
    samvaadSyncHandle.stop();
    followUpSchedulerHandle.stop();
    oauthRefreshHandle.stop();
    httpServer.closeIdleConnections?.();
    const forceCloseConnections = setTimeout(() => {
      httpServer.closeAllConnections?.();
    }, 400);
    forceCloseConnections.unref?.();
    await new Promise((resolve) => httpServer.close(resolve));
    clearTimeout(forceCloseConnections);
    await queueManager.close();
    await store.close();
    clearTimeout(forceExitTimer);
    console.log(JSON.stringify({ level: 'info', event: 'shutdown_complete', signal }));
    process.exit(0);
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', event: 'shutdown_error', error: err?.message || String(err) }));
    process.exit(1);
  }
};
process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('unhandledRejection', (reason) => {
  console.error(JSON.stringify({ level: 'error', event: 'unhandled_rejection', message: reason?.message || String(reason) }));
});
