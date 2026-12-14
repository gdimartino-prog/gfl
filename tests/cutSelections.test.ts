import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCutsPostPayload,
  countCutSelections,
  findDraftPickCutInfo,
  formatCutDate,
  getCutPlayerIdentity,
  isCutsDeadlinePassed,
  mergeCutsWithRoster,
  normalizeCutStatus,
  normalizeDraftPlayerName,
  parseCutsConfig,
  resolvePlayerCutStatus,
  validateAndApplyCutToggle,
  type CutsConfig,
  type CutRosterPlayer,
  type TeamCutHistoryRow,
} from '../lib/cutSelections';

const DEFAULT_CFG: CutsConfig = {
  cutsYear: '2026',
  protectedLimit: 30,
  pullbackLimit: 8,
  cutsDueDate: '2026-12-31T23:59:59Z',
};

test('parseCutsConfig handles standard keys, draft_year fallback, defaults, and malformed values', () => {
  const cfg = parseCutsConfig([
    { setting: 'limit_protected', value: '28' },
    { setting: 'limit_pullback', value: '6' },
    { setting: 'cuts_year', value: '2026' },
    { setting: 'cuts_due_date', value: '2026-08-15T23:59:00Z' },
  ]);
  assert.deepEqual(cfg, {
    cutsYear: '2026',
    protectedLimit: 28,
    pullbackLimit: 6,
    cutsDueDate: '2026-08-15T23:59:00Z',
  });

  // Fallback to draft_year when cuts_year is missing; supports `rule` property too
  const fallbackCfg = parseCutsConfig([
    { rule: 'protected', value: 'invalid' },
    { rule: 'pullback', value: '-4' },
    { rule: 'draft_year', value: '2027' },
  ]);
  assert.deepEqual(fallbackCfg, {
    cutsYear: '2027',
    protectedLimit: 30,
    pullbackLimit: 8,
    cutsDueDate: '',
  });
});

test('isCutsDeadlinePassed handles past, future, empty, and invalid dates', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  assert.equal(isCutsDeadlinePassed('', now), false);
  assert.equal(isCutsDeadlinePassed('not-a-date', now), false);
  assert.equal(isCutsDeadlinePassed('2026-12-13T11:59:59Z', now), true);
  assert.equal(isCutsDeadlinePassed('2026-12-13T12:00:01Z', now), false);
});

test('normalizeCutStatus normalizes valid and unknown values safely', () => {
  assert.equal(normalizeCutStatus('Protected'), 'protected');
  assert.equal(normalizeCutStatus(' PULLBACK '), 'pullback');
  assert.equal(normalizeCutStatus('Cut'), 'cut');
  assert.equal(normalizeCutStatus(undefined), 'cut');
  assert.equal(normalizeCutStatus('something-else'), 'cut');
});

test('getCutPlayerIdentity produces identical keys for /api/rosters and /api/nfl-stats shapes', () => {
  const rosterShape: CutRosterPlayer = {
    identity: 'josh|allen|29|qb||',
    first: 'Josh',
    last: 'Allen',
    age: '29',
    offensePos: 'QB',
    defensePos: null,
    specialPos: null,
  };
  const nflStatsShape: CutRosterPlayer = {
    identity: null,
    first: 'Josh',
    last: 'Allen',
    age: 29,
    offense: 'QB',
    defense: null,
    special: null,
  };
  assert.equal(getCutPlayerIdentity(rosterShape), 'josh|allen|29|qb||');
  assert.equal(getCutPlayerIdentity(nflStatsShape), 'josh|allen|29|qb||');
});

test('mergeCutsWithRoster handles exact match, age-change fallback without orphan duplication, and true orphans', () => {
  const roster: CutRosterPlayer[] = [
    { first: 'Josh', last: 'Allen', age: 30, offensePos: 'QB' }, // aged up from 29 -> 30
    { first: 'James', last: 'Cook', age: 26, offensePos: 'RB' },
    { first: 'Khalil', last: 'Shakir', age: 26, offensePos: 'WR' },
  ];
  const rawSelections: Record<string, string> = {
    'josh|allen|29|qb||': 'Protected', // age-change fallback match
    'james|cook|26|rb||': 'Pullback', // exact match
    'stefon|diggs|32|wr||': 'Protected', // traded/dropped player still saved -> orphan
    'gabe|davis|27|wr||': 'Cut', // cut orphan should be ignored
  };

  const merged = mergeCutsWithRoster(roster, rawSelections);
  assert.equal(merged.selections['josh|allen|30|qb||'], 'protected');
  assert.equal(merged.selections['james|cook|26|rb||'], 'pullback');
  assert.equal(merged.selections['khalil|shakir|26|wr||'], 'cut');

  // Only Stefon Diggs should appear in orphanedPlayers (Josh Allen matched via partial key, Gabe Davis was 'cut')
  assert.deepEqual(merged.orphanedPlayers, [
    { id: 'stefon|diggs|32|wr||', status: 'protected', name: 'STEFON DIGGS' },
  ]);
});

test('validateAndApplyCutToggle enforces toggle-to-cut, QB max-2 rule, switching kept QB status, and slot limits with orphans', () => {
  const qb1: CutRosterPlayer = { first: 'Josh', last: 'Allen', age: 29, offense: 'QB' };
  const qb2: CutRosterPlayer = { first: 'Drake', last: 'Maye', age: 23, offense: 'QB' };
  const qb3: CutRosterPlayer = { first: 'Bo', last: 'Nix', age: 25, offense: 'QB' };
  const rb1: CutRosterPlayer = { first: 'Bijan', last: 'Robinson', age: 24, offense: 'RB' };
  const wr1: CutRosterPlayer = { first: 'CeeDee', last: 'Lamb', age: 27, offense: 'WR' };
  const roster = [qb1, qb2, qb3, rb1, wr1];

  const baseSelections = {
    'josh|allen|29|qb||': 'protected' as const,
    'drake|maye|23|qb||': 'pullback' as const,
    'bo|nix|25|qb||': 'cut' as const,
    'bijan|robinson|24|rb||': 'protected' as const,
    'ceedee|lamb|27|wr||': 'cut' as const,
  };

  // Blocking a 3rd kept QB
  const thirdQb = validateAndApplyCutToggle({
    roster,
    selections: baseSelections,
    orphanedPlayers: [],
    config: DEFAULT_CFG,
    playerIdentity: 'bo|nix|25|qb||',
    targetStatus: 'protected',
  });
  assert.equal(thirdQb.ok, false);
  if (!thirdQb.ok) assert.match(thirdQb.error, /2 QBs/);

  // Allowing an already-kept QB to switch directly between protected and pullback
  const switchQb = validateAndApplyCutToggle({
    roster,
    selections: baseSelections,
    orphanedPlayers: [],
    config: DEFAULT_CFG,
    playerIdentity: 'josh|allen|29|qb||',
    targetStatus: 'pullback',
  });
  assert.equal(switchQb.ok, true);
  if (switchQb.ok) {
    assert.equal(switchQb.nextStatus, 'pullback');
    assert.equal(switchQb.nextSelections['josh|allen|29|qb||'], 'pullback');
  }

  // Clicking active 'protected' toggles back to 'cut'
  const toggleOff = validateAndApplyCutToggle({
    roster,
    selections: baseSelections,
    orphanedPlayers: [],
    config: DEFAULT_CFG,
    playerIdentity: 'bijan|robinson|24|rb||',
    targetStatus: 'protected',
  });
  assert.equal(toggleOff.ok, true);
  if (toggleOff.ok) {
    assert.equal(toggleOff.nextStatus, 'cut');
    assert.equal(toggleOff.nextSelections['bijan|robinson|24|rb||'], 'cut');
  }

  // Protected limit counts orphaned entries
  const tightCfg: CutsConfig = { ...DEFAULT_CFG, protectedLimit: 3, pullbackLimit: 1 };
  const protLimit = validateAndApplyCutToggle({
    roster,
    selections: baseSelections,
    orphanedPlayers: [{ id: 'old|player|30|wr||', status: 'protected', name: 'OLD PLAYER' }],
    config: tightCfg,
    playerIdentity: 'ceedee|lamb|27|wr||',
    targetStatus: 'protected',
  });
  assert.equal(protLimit.ok, false);
  if (!protLimit.ok) assert.match(protLimit.error, /Limit 3 Protected/);

  // Pullback limit blocks exceeding pullbackLimit
  const pullLimit = validateAndApplyCutToggle({
    roster,
    selections: baseSelections,
    orphanedPlayers: [],
    config: tightCfg,
    playerIdentity: 'ceedee|lamb|27|wr||',
    targetStatus: 'pullback',
  });
  assert.equal(pullLimit.ok, false);
  if (!pullLimit.ok) assert.match(pullLimit.error, /Limit 1 Pullback/);
});

test('countCutSelections, resolvePlayerCutStatus, and buildCutsPostPayload include roster + orphans', () => {
  const roster: CutRosterPlayer[] = [
    { first: 'Josh', last: 'Allen', age: 30, offensePos: 'QB' },
    { first: 'James', last: 'Cook', age: 26, offensePos: 'RB' },
  ];
  const selections = {
    'josh|allen|30|qb||': 'protected' as const,
    'james|cook|26|rb||': 'cut' as const,
  };
  const orphans = [{ id: 'old|vet|34|lb||', status: 'pullback' as const, name: 'OLD VET' }];

  assert.equal(resolvePlayerCutStatus({ first: 'Josh', last: 'Allen', age: 31, offense: 'QB' }, selections), 'protected');
  assert.deepEqual(countCutSelections(roster, selections, orphans), {
    protected: 1,
    pullback: 1,
    cut: 1,
  });

  const payload = buildCutsPostPayload(roster, selections, orphans);
  assert.deepEqual(payload, [
    { identity: 'josh|allen|30|qb||', status: 'protected' },
    { identity: 'james|cook|26|rb||', status: 'cut' },
    { identity: 'old|vet|34|lb||', status: 'pullback' },
  ]);
});

test('normalizeDraftPlayerName strips position prefixes and normalizes spacing/casing', () => {
  assert.equal(normalizeDraftPlayerName('OLB - Abdul Carter'), 'abdul carter');
  assert.equal(normalizeDraftPlayerName('WR/RET - Isaiah Williams'), 'isaiah williams');
  assert.equal(normalizeDraftPlayerName('DE-LB - Kwity Paye'), 'kwity paye');
  assert.equal(normalizeDraftPlayerName('  Kai   Kroeger '), 'kai kroeger');
  assert.equal(normalizeDraftPlayerName(null), '');
});

test('formatCutDate formats ET dates cleanly and falls back to year', () => {
  assert.equal(formatCutDate('2026-12-11T16:18:29.118Z', 2026), 'Dec 11, 2026');
  assert.equal(formatCutDate(null, 2025), '2025');
  assert.equal(formatCutDate('not-a-date', 2025), '2025');
  assert.equal(formatCutDate(null, null), '');
});

test('findDraftPickCutInfo matches same-year and later-year cuts while ignoring protected, pullback, and prior-year rows', () => {
  const historyRows: TeamCutHistoryRow[] = [
    // Prior-year cut before the 2026 draft pick (must be ignored)
    { year: 2025, firstName: 'Abdul', lastName: 'Carter', status: 'cut', datetime: '2026-01-08T22:23:46.000Z' },
    // Same-year cut
    { year: 2026, firstName: 'Devin', lastName: 'White', status: 'cut', datetime: '2026-12-11T16:18:29.118Z' },
    // Later-year cut
    { year: 2027, firstName: 'Tyquan', lastName: 'Thornton', status: 'cut', datetime: '2027-12-10T16:30:16.109Z' },
    // Protected & pullback must not show as Cut
    { year: 2026, firstName: 'Tetairoa', lastName: 'McMillan', status: 'protected', datetime: '2026-12-11T16:18:29.118Z' },
    { year: 2026, firstName: 'Jaxson', lastName: 'Dart', status: 'pullback', datetime: '2026-12-11T16:18:29.118Z' },
    // Cut in 2026, then protected in 2027 -> latest is protected so returns null
    { year: 2026, firstName: 'Jayden', lastName: 'Higgins', status: 'cut', datetime: '2026-12-11T16:18:29.118Z' },
    { year: 2027, firstName: 'Jayden', lastName: 'Higgins', status: 'protected', datetime: '2027-12-11T16:18:29.118Z' },
  ];

  // Prior-year cut ignored
  assert.equal(
    findDraftPickCutInfo({ draftedPlayer: 'OLB - Abdul Carter', year: 2026 }, historyRows),
    null,
  );

  // Same-year cut matched with formatted date
  const devin = findDraftPickCutInfo({ draftedPlayer: 'LB - Devin White', year: 2026 }, historyRows);
  assert.deepEqual(devin, {
    year: 2026,
    datetime: '2026-12-11T16:18:29.118Z',
    formattedDate: 'Dec 11, 2026',
  });

  // Later-year cut matched
  const tyquan = findDraftPickCutInfo({ draftedPlayer: 'WR/KR - Tyquan Thornton', year: 2026 }, historyRows);
  assert.equal(tyquan?.year, 2027);
  assert.equal(tyquan?.formattedDate, 'Dec 10, 2027');

  // Protected and pullback ignored
  assert.equal(findDraftPickCutInfo({ draftedPlayer: 'WR - Tetairoa McMillan', year: 2026 }, historyRows), null);
  assert.equal(findDraftPickCutInfo({ draftedPlayer: 'QB - Jaxson Dart', year: 2026 }, historyRows), null);

  // Cut in 2026 then protected in 2027 -> null
  assert.equal(findDraftPickCutInfo({ draftedPlayer: 'WR - Jayden Higgins', year: 2026 }, historyRows), null);

  // liveOverlay overrides the active cutsYear in-memory
  const liveProtected = findDraftPickCutInfo(
    { draftedPlayer: 'LB - Devin White', year: 2026 },
    historyRows,
    { year: '2026', selections: { 'devin|white|27||lb|': 'protected' } },
  );
  assert.equal(liveProtected, null);

  const liveCut = findDraftPickCutInfo(
    { draftedPlayer: 'WR - Tetairoa McMillan', year: 2026 },
    historyRows,
    { year: '2026', selections: { 'tetairoa|mcmillan|23|wr||': 'cut' } },
  );
  assert.equal(liveCut?.year, 2026);
  assert.equal(liveCut?.formattedDate, 'Dec 11, 2026');
});
