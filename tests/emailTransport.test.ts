import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RESEND_FROM,
  selectEmailProvider,
  resolveFromAddress,
  isPermanentEmailError,
} from '../lib/emailTransport';

test('selectEmailProvider prefers Resend when RESEND_API_KEY is present', () => {
  assert.equal(
    selectEmailProvider({ resendApiKey: 're_test_123', gmailAppPassword: 'abcd efgh ijkl mnop' }),
    'resend',
  );
  assert.equal(
    selectEmailProvider({ resendApiKey: '  re_test_123  ' }),
    'resend',
  );
});

test('selectEmailProvider falls back to Gmail when Resend key is absent or blank', () => {
  assert.equal(
    selectEmailProvider({ resendApiKey: '   ', gmailAppPassword: 'abcd efgh ijkl mnop' }),
    'gmail',
  );
  assert.equal(
    selectEmailProvider({ gmailAppPassword: 'abcdefghijklmnop' }),
    'gmail',
  );
});

test('selectEmailProvider returns none when neither credential is configured', () => {
  assert.equal(selectEmailProvider({}), 'none');
  assert.equal(selectEmailProvider({ resendApiKey: '', gmailAppPassword: '   ' }), 'none');
});

test('resolveFromAddress uses NOTIFY_FROM_EMAIL when set, otherwise provider default', () => {
  assert.equal(
    resolveFromAddress('resend', { notifyFromEmail: '  GFL <alerts@gddevco.com>  ', notifyMyEmail: 'owner@example.com' }),
    'GFL <alerts@gddevco.com>',
  );
  assert.equal(
    resolveFromAddress('resend', { notifyMyEmail: 'owner@example.com' }),
    DEFAULT_RESEND_FROM,
  );
  assert.equal(
    resolveFromAddress('gmail', { notifyMyEmail: 'owner@example.com' }),
    'GFL <owner@example.com>',
  );
  assert.equal(
    resolveFromAddress('gmail', {}),
    'GFL <gdimartino@gmail.com>',
  );
});

test('isPermanentEmailError classifies Resend 4xx (excluding 408/429) as permanent', () => {
  assert.equal(isPermanentEmailError('resend', { statusCode: 401 }), true);
  assert.equal(isPermanentEmailError('resend', { statusCode: 403 }), true);
  assert.equal(isPermanentEmailError('resend', { statusCode: 422 }), true);
  assert.equal(isPermanentEmailError('resend', { statusCode: 408 }), false);
  assert.equal(isPermanentEmailError('resend', { statusCode: 429 }), false);
  assert.equal(isPermanentEmailError('resend', { statusCode: 500 }), false);
  assert.equal(isPermanentEmailError('resend', { statusCode: null }), false);
  assert.equal(isPermanentEmailError('resend', new Error('network')), false);
});

test('isPermanentEmailError classifies Gmail 5xx responseCode as permanent', () => {
  assert.equal(isPermanentEmailError('gmail', { responseCode: 535 }), true);
  assert.equal(isPermanentEmailError('gmail', { responseCode: 550 }), true);
  assert.equal(isPermanentEmailError('gmail', { responseCode: 421 }), false);
  assert.equal(isPermanentEmailError('gmail', null), false);
});
