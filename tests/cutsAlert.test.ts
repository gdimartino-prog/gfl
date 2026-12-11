import test from 'node:test';
import assert from 'node:assert/strict';
import {
  URGENT_CUTS_WINDOW_DAYS,
  buildCutsAlertSubject,
  formatCutsCountdown,
  isCutsAlertUrgent,
} from '../lib/cutsAlert';

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

test('isCutsAlertUrgent is true only when strictly less than 20 days remain', () => {
  assert.equal(URGENT_CUTS_WINDOW_DAYS, 20);
  assert.equal(isCutsAlertUrgent(71 * MS_PER_DAY + 18 * MS_PER_HOUR), false);
  assert.equal(isCutsAlertUrgent(20 * MS_PER_DAY), false);
  assert.equal(isCutsAlertUrgent(20 * MS_PER_DAY - 1), true);
  assert.equal(isCutsAlertUrgent(5 * MS_PER_HOUR), true);
});

test('buildCutsAlertSubject omits URGENT prefix at >= 20 days and includes it under 20 days', () => {
  assert.equal(
    buildCutsAlertSubject(71 * MS_PER_DAY + 18 * MS_PER_HOUR),
    'GFL Roster Requirements (71d 18h remaining)',
  );
  assert.equal(
    buildCutsAlertSubject(20 * MS_PER_DAY),
    'GFL Roster Requirements (20d 0h remaining)',
  );
  assert.equal(
    buildCutsAlertSubject(20 * MS_PER_DAY - 1),
    'URGENT: GFL Roster Requirements (19d 23h remaining)',
  );
  assert.equal(
    buildCutsAlertSubject(5 * MS_PER_HOUR),
    'URGENT: GFL Roster Requirements (0d 5h remaining)',
  );
  assert.equal(formatCutsCountdown(-1000), '0d 0h remaining');
});
