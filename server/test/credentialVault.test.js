import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDataStore } from '../src/db/store.js';
import { isSealedCredential, openCredential, sealCredential } from '../src/utils/credentialVault.js';

test('credential vault encrypts credentials with authenticated encryption and rejects tampering', () => {
  const secret = 'stable-test-provider-credentials-key';
  const sealed = sealCredential('private-access-token', secret);
  assert.notEqual(sealed, 'private-access-token');
  assert.equal(isSealedCredential(sealed), true);
  assert.equal(openCredential(sealed, secret), 'private-access-token');
  assert.throws(() => openCredential(`${sealed.slice(0, -1)}x`, secret), /cannot be decrypted/);
});

test('settings persist OAuth and SIP credentials encrypted and return decrypted values to trusted server code', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'calling-studio-vault-'));
  const dataFilePath = path.join(directory, 'store.json');
  const config = {
    nodeEnv: 'test',
    mongodbUri: '',
    providerCredentialsKey: 'stable-test-provider-credentials-key'
  };
  let store = await createDataStore(config, { forceLocalStore: true, dataFilePath });
  try {
    await store.updateSettings({
      sarvamMcpAuth: { accessToken: 'private-access-token', refreshToken: 'private-refresh-token' },
      telephonyConfig: { sipPassword: 'private-sip-password' }
    });
    const raw = await fs.readFile(dataFilePath, 'utf8');
    assert.equal(raw.includes('private-access-token'), false);
    assert.equal(raw.includes('private-refresh-token'), false);
    assert.equal(raw.includes('private-sip-password'), false);

    const settings = await store.getSettings();
    assert.equal(settings.sarvamMcpAuth.accessToken, 'private-access-token');
    assert.equal(settings.sarvamMcpAuth.refreshToken, 'private-refresh-token');
    assert.equal(settings.telephonyConfig.sipPassword, 'private-sip-password');

    const legacyState = JSON.parse(raw);
    legacyState.settings.sarvamMcpAuth.accessToken = 'legacy-plaintext-token';
    await fs.writeFile(dataFilePath, JSON.stringify(legacyState), 'utf8');
    await store.close();
    store = await createDataStore(config, { forceLocalStore: true, dataFilePath });
    const protection = await store.protectProviderCredentialsAtRest();
    assert.equal(protection.protected, true);
    const migratedRaw = await fs.readFile(dataFilePath, 'utf8');
    assert.equal(migratedRaw.includes('legacy-plaintext-token'), false);
    assert.equal((await store.getSettings()).sarvamMcpAuth.accessToken, 'legacy-plaintext-token');
  } finally {
    await store.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
