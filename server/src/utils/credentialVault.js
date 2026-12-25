import crypto from 'node:crypto';

const PREFIX = 'sealed:v1:';

function deriveKey(secret) {
  const value = String(secret || '').trim();
  if (!value) throw new Error('PROVIDER_CREDENTIALS_KEY or a stable JWT_SECRET is required to encrypt provider credentials.');
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    Buffer.from(value, 'utf8'),
    Buffer.from('calling-studio-provider-credentials-v1', 'utf8'),
    Buffer.from('aes-256-gcm', 'utf8'),
    32
  ));
}

export function isSealedCredential(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function sealCredential(value, secret) {
  const plainText = String(value || '');
  if (!plainText || isSealedCredential(plainText)) return plainText;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function openCredential(value, secret) {
  const sealed = String(value || '');
  if (!isSealedCredential(sealed)) return sealed;
  const parts = sealed.slice(PREFIX.length).split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('Stored provider credential has an invalid encrypted format.');
  try {
    const decodeCanonical = (encoded) => {
      if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid base64url credential encoding.');
      const decoded = Buffer.from(encoded, 'base64url');
      if (decoded.toString('base64url') !== encoded) throw new Error('Non-canonical base64url credential encoding.');
      return decoded;
    };
    const iv = decodeCanonical(parts[0]);
    const tag = decodeCanonical(parts[1]);
    const ciphertext = decodeCanonical(parts[2]);
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid authenticated credential envelope.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final()
    ]).toString('utf8');
  } catch {
    throw new Error('Stored provider credentials cannot be decrypted. Verify PROVIDER_CREDENTIALS_KEY or the stable JWT_SECRET used when they were saved.');
  }
}

function mapProviderCredentials(settings, mapper) {
  const result = { ...(settings || {}) };
  const auth = result.sarvamMcpAuth && typeof result.sarvamMcpAuth === 'object'
    ? { ...result.sarvamMcpAuth }
    : null;
  if (auth) {
    for (const field of ['accessToken', 'refreshToken']) {
      if (auth[field]) auth[field] = mapper(auth[field]);
    }
    result.sarvamMcpAuth = auth;
  }
  const telephony = result.telephonyConfig && typeof result.telephonyConfig === 'object'
    ? { ...result.telephonyConfig }
    : null;
  if (telephony?.sipPassword) {
    telephony.sipPassword = mapper(telephony.sipPassword);
    result.telephonyConfig = telephony;
  }
  return result;
}

export function sealProviderCredentials(settings, secret) {
  return mapProviderCredentials(settings, (value) => sealCredential(value, secret));
}

export function openProviderCredentials(settings, secret) {
  return mapProviderCredentials(settings, (value) => openCredential(value, secret));
}

export function hasPlainProviderCredentials(settings) {
  const auth = settings?.sarvamMcpAuth || {};
  const telephony = settings?.telephonyConfig || {};
  return ['accessToken', 'refreshToken'].some((field) => Boolean(auth[field]) && !isSealedCredential(auth[field]))
    || Boolean(telephony.sipPassword && !isSealedCredential(telephony.sipPassword));
}
