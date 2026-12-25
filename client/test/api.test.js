import assert from 'node:assert/strict';
import test from 'node:test';
import { apiRawFetch } from '../src/lib/api.js';

test('company list reads use the selected workspace while writes stay unscoped', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalLocalStorage = globalThis.localStorage;
  const requests = [];

  globalThis.localStorage = {
    getItem: (key) => key === 'm2w_company_id' ? 'company-pr-sparkz-4aw2' : null,
    setItem() {},
    removeItem() {}
  };
  globalThis.fetch = async (_url, options) => {
    requests.push(new Headers(options.headers));
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = originalLocalStorage;
  });

  await apiRawFetch('/api/companies');
  await apiRawFetch('/api/companies', { method: 'POST', body: '{}' });

  assert.equal(requests[0].get('X-Company-Id'), 'company-pr-sparkz-4aw2');
  assert.equal(requests[1].get('X-Company-Id'), null);
});
