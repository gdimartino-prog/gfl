export const URGENT_CUTS_WINDOW_DAYS = 20;

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export function formatCutsCountdown(timeLeftMs: number): string {
  const clamped = Math.max(0, timeLeftMs);
  const days = Math.floor(clamped / MS_PER_DAY);
  const hours = Math.floor((clamped % MS_PER_DAY) / MS_PER_HOUR);
  return `${days}d ${hours}h remaining`;
}

export function isCutsAlertUrgent(timeLeftMs: number): boolean {
  return timeLeftMs < URGENT_CUTS_WINDOW_DAYS * MS_PER_DAY;
}

export function buildCutsAlertSubject(timeLeftMs: number): string {
  const countdownText = formatCutsCountdown(timeLeftMs);
  return isCutsAlertUrgent(timeLeftMs)
    ? `URGENT: GFL Roster Requirements (${countdownText})`
    : `GFL Roster Requirements (${countdownText})`;
}
