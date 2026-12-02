export type EmailProvider = 'resend' | 'gmail' | 'none';

export const DEFAULT_RESEND_FROM = 'GFL <noreply@gddevco.com>';

/**
 * Selects the active email transport provider from runtime env credentials.
 * Resend takes precedence when configured so cloud deployments avoid Gmail SMTP IP blocks.
 */
export function selectEmailProvider(env: {
  resendApiKey?: string;
  gmailAppPassword?: string;
}): EmailProvider {
  if (env.resendApiKey?.trim()) return 'resend';
  if (env.gmailAppPassword?.replace(/\s+/g, '')) return 'gmail';
  return 'none';
}

/**
 * Resolves the sender address for the chosen provider, respecting NOTIFY_FROM_EMAIL overrides.
 */
export function resolveFromAddress(
  provider: 'resend' | 'gmail',
  env: { notifyFromEmail?: string; notifyMyEmail?: string },
): string {
  const override = env.notifyFromEmail?.trim();
  if (override) return override;
  if (provider === 'resend') return DEFAULT_RESEND_FROM;
  const fallbackEmail = (env.notifyMyEmail || 'gdimartino@gmail.com').trim();
  return `GFL <${fallbackEmail}>`;
}

/**
 * Identifies non-retryable provider errors so retries don't waste time on invalid auth/payloads.
 */
export function isPermanentEmailError(
  provider: 'resend' | 'gmail',
  err: { statusCode?: number | null; responseCode?: number } | unknown,
): boolean {
  if (!err || typeof err !== 'object') return false;
  if (provider === 'resend') {
    const statusCode = (err as { statusCode?: number | null }).statusCode;
    return (
      typeof statusCode === 'number' &&
      statusCode >= 400 &&
      statusCode < 500 &&
      statusCode !== 408 &&
      statusCode !== 429
    );
  }
  const responseCode = (err as { responseCode?: number }).responseCode;
  return typeof responseCode === 'number' && responseCode >= 500 && responseCode < 600;
}
