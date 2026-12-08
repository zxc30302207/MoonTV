/** @jest-environment node */
import {
  generateTVBoxPassword,
  getTVBoxAccessConfig,
  isValidTVBoxPassword,
  verifyTVBoxPassword,
} from './tvbox-security';

const originalEnv = { ...process.env };
const configuredPassword = 'tvbox-secret-long-enough';

afterEach(() => {
  process.env = { ...originalEnv };
});

test('local TVBox requires explicit enablement and a distinct environment secret', () => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localstorage';
  process.env.PASSWORD = 'primary-site-password';
  process.env.TVBOX_PASSWORD = configuredPassword;
  delete process.env.TVBOX_ENABLED;
  const config = { SiteConfig: {} };

  expect(getTVBoxAccessConfig(config)).toEqual({
    enabled: false,
    password: configuredPassword,
  });
  process.env.TVBOX_ENABLED = 'true';
  expect(getTVBoxAccessConfig(config)).toEqual({
    enabled: true,
    password: configuredPassword,
  });
});

test('TVBox password verification rejects weak configuration and accepts valid clients', () => {
  expect(isValidTVBoxPassword('fifteen-chars!!')).toBe(false);
  expect(verifyTVBoxPassword('weak-secret', 'weak-secret')).toBe(false);
  expect(verifyTVBoxPassword(configuredPassword, configuredPassword)).toBe(
    true
  );
  expect(verifyTVBoxPassword('incorrect-secret', configuredPassword)).toBe(
    false
  );
});

test('generated TVBox passwords satisfy the enforced strength policy', () => {
  const generated = generateTVBoxPassword();
  expect(generated).toMatch(/^[A-Za-z0-9_-]{32}$/);
  expect(isValidTVBoxPassword(generated)).toBe(true);
});
