import { createHash, randomBytes, timingSafeEqual } from 'crypto';

export const MIN_TVBOX_PASSWORD_LENGTH = 16;
export const MAX_TVBOX_PASSWORD_LENGTH = 256;

type TVBoxConfigSource = {
  SiteConfig: {
    TVBoxEnabled?: boolean;
    TVBoxPassword?: string;
  };
};

export function getTVBoxAccessConfig(config: TVBoxConfigSource): {
  enabled: boolean;
  password: string;
} {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return {
      enabled:
        String(process.env.TVBOX_ENABLED || '').trim().toLowerCase() ===
        'true',
      password: process.env.TVBOX_PASSWORD || '',
    };
  }

  return {
    enabled: config.SiteConfig.TVBoxEnabled === true,
    password: config.SiteConfig.TVBoxPassword || '',
  };
}

export function isValidTVBoxPassword(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length >= MIN_TVBOX_PASSWORD_LENGTH &&
    password.length <= MAX_TVBOX_PASSWORD_LENGTH
  );
}

export function verifyTVBoxPassword(
  inputPassword: string,
  configuredPassword: string
): boolean {
  if (
    !isValidTVBoxPassword(configuredPassword) ||
    inputPassword.length > MAX_TVBOX_PASSWORD_LENGTH
  ) {
    return false;
  }

  const inputDigest = createHash('sha256').update(inputPassword).digest();
  const configuredDigest = createHash('sha256')
    .update(configuredPassword)
    .digest();
  return timingSafeEqual(inputDigest, configuredDigest);
}

export function generateTVBoxPassword(): string {
  return randomBytes(24).toString('base64url');
}
