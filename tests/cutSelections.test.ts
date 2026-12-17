import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCutsPostPayload,
  countCutSelections,
  extractInjuryPickupPlayerName,
  findDraftPickCutInfo,
  findPostDeadlineInjuryPickupNames,
  formatCutDate,
  getCutPlayerIdentity,
  isCutsDeadlinePassed,
  isPlayerCutLocked,
  mergeCutsWithRoster,
  normalizeCutStatus,
  normalizeDraftPlayerName,
  parseCutsConfig,
  resolveEffectiveCutStatus,
  resolveLockedCutIdentities,
  resolvePlayerCutStatus,
  validateAndApplyCutToggle,
  type CutsConfig,
  type CutRosterPlayer,
  type InjuryPickupTxRow,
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

test('extractInjuryPickupPlayerName handles standard, combo-pos, hyphenated, apostrophe, and suffix names', () => {
  assert.equal(
    extractInjuryPickupPlayerName('S - Dadr Taylor-Demerson for injury to S - Brian Branch in week 11 for 5 weeks'),
    'dadr taylor-demerson',
  );
  assert.equal(
    extractInjuryPickupPlayerName('LB-S - Kyle Dugger for injury to S - Xavier Woods in week 9 for 4 weeks'),
    'kyle dugger',
  );
  assert.equal(
    extractInjuryPickupPlayerName('WR/PR - Calvin Austin III for injury to WR/PR - Khalil Shakir in week 9 for 1 weeks'),
    'calvin austin iii',
  );
  assert.equal(
    extractInjuryPickupPlayerName("CB - Adoree' Jackson for injury to CB - Denzel Ward in week 13 for 2 weeks"),
    "adoree' jackson",
  );
  assert.equal(
    extractInjuryPickupPlayerName('WR - Calvin Ridley FOR INJURY TO WR - TERRY MCLAURIN IN WEEK 9 FOR 4 WEEKS'),
    'calvin ridley',
  );
  assert.equal(
    extractInjuryPickupPlayerName('TE/KR - Austin Hooper'),
    'austin hooper',
  );
  assert.equal(extractInjuryPickupPlayerName(null), '');
});

test('findPostDeadlineInjuryPickupNames filters by deadline, team identifiers, season, and subsequent ADD override', () => {
  const deadline = '2026-11-03T16:00:00-05:00'; // 2026-11-03T21:00:00.000Z
  const txs: InjuryPickupTxRow[] = [
    // Pre-deadline injury pickup -> NOT locked
    {
      type: 'INJURY PICKUP',
      date: '2026-10-25T14:15:11.221Z',
      toTeam: 'Kigali',
      description: 'RB - Nick Chubb for injury to DT - Ed Oliver in week 1 for 5 weeks',
      season: 2026,
    },
    // Exactly at deadline -> NOT locked (strictly after)
    {
      type: 'INJURY PICKUP',
      date: '2026-11-03T21:00:00.000Z',
      toTeam: 'Kigali',
      description: 'WR - Exact Deadline for injury to WR - Someone in week 9 for 2 weeks',
      season: 2026,
    },
    // Post-deadline injury pickup matched by team full name -> LOCKED
    {
      type: 'INJURY PICKUP',
      date: '2026-11-11T04:20:05.452Z',
      toTeam: 'LE',
      description: 'S - Jordan Poyer for injury to S - Jalen Pitre in week 7 for 3 weeks',
      season: 2026,
    },
    // Post-deadline injury pickup matched by teamshort -> LOCKED
    {
      type: 'INJURY PICKUP',
      date: '2026-11-11T04:21:04.406Z',
      toTeam: 'les',
      description: 'CB - Brandin Echols for injury to CB - Taron Johnson in week 7 for 3 weeks',
      season: 2026,
    },
    // Different team -> NOT locked for LE
    {
      type: 'INJURY PICKUP',
      date: '2026-12-10T02:30:56.446Z',
      toTeam: 'Old Bridge',
      description: 'DE - Tyree Wilson for injury to DE - Jermaine Johnson in week 13 for 3 weeks',
      season: 2026,
    },
    // Different season -> NOT locked for 2026
    {
      type: 'INJURY PICKUP',
      date: '2026-12-10T02:30:56.446Z',
      toTeam: 'LE',
      description: 'TE - Prior Season for injury to TE - Someone in week 13 for 3 weeks',
      season: 2025,
    },
    // Superseded by a later permanent ADD -> NOT locked
    {
      type: 'INJURY PICKUP',
      date: '2026-11-10T10:00:00.000Z',
      toTeam: 'LE',
      description: 'WR - ReSigned Player for injury to WR - Starter in week 10 for 3 weeks',
      season: 2026,
    },
    {
      type: 'ADD',
      date: '2026-11-12T10:00:00.000Z',
      toTeam: 'LE',
      description: 'WR - ReSigned Player',
      season: 2026,
    },
    // Null season still matches
    {
      type: 'INJURY PICKUP',
      date: '2026-11-15T10:00:00.000Z',
      toTeam: 'LE',
      description: 'DT - Null Season for injury to DT - Starter in week 11 for 2 weeks',
      season: null,
    },
  ];

  const lockedForLe = findPostDeadlineInjuryPickupNames({
    transactions: txs,
    teamIdentifiers: ['LES', 'LE'],
    faDeadlineRaw: deadline,
    seasonYear: 2026,
  });
  assert.deepEqual(
    Array.from(lockedForLe).sort(),
    ['brandin echols', 'jordan poyer', 'null season'],
  );

  // Unset or invalid FA deadline yields empty set
  assert.equal(
    findPostDeadlineInjuryPickupNames({
      transactions: txs,
      teamIdentifiers: ['LES', 'LE'],
      faDeadlineRaw: '',
      seasonYear: 2026,
    }).size,
    0,
  );
  assert.equal(
    findPostDeadlineInjuryPickupNames({
      transactions: txs,
      teamIdentifiers: ['LES', 'LE'],
      faDeadlineRaw: 'not-a-date',
      seasonYear: 2026,
    }).size,
    0,
  );
});

test('resolveLockedCutIdentities and isPlayerCutLocked work across roster/stats shapes and age changes', () => {
  const roster: CutRosterPlayer[] = [
    { first: 'Jordan', last: 'Poyer', age: 35, defensePos: 'S' },
    { first: 'Josh', last: 'Allen', age: 29, offensePos: 'QB' },
  ];
  const lockedNames = new Set(['jordan poyer']);
  const lockedIds = resolveLockedCutIdentities(roster, lockedNames);
  assert.deepEqual(Array.from(lockedIds), ['jordan|poyer|35||s|']);

  // Matches /api/nfl-stats shape with age increment
  assert.equal(
    isPlayerCutLocked({ first: 'Jordan', last: 'Poyer', age: 36, defense: 'S' }, lockedIds),
    true,
  );
  // Matches truncated (<6-part) identity strings to prevent lock bypasses
  assert.equal(
    isPlayerCutLocked({ identity: 'jordan|poyer|35||s' }, lockedIds),
    true,
  );
  assert.equal(
    isPlayerCutLocked({ identity: 'jordan|poyer' }, lockedIds),
    true,
  );
  assert.equal(
    isPlayerCutLocked({ first: 'Josh', last: 'Allen', age: 29, offense: 'QB' }, lockedIds),
    false,
  );
});

test('locked post-deadline injury pickups are excluded from counts/payload for coaches and overridable by commissioners', () => {
  const keeper: CutRosterPlayer = { first: 'Josh', last: 'Allen', age: 29, offensePos: 'QB' };
  const normalCut: CutRosterPlayer = { first: 'Bench', last: 'Guy', age: 27, offensePos: 'WR' };
  const injPlayer: CutRosterPlayer = { first: 'Cole', last: 'Kmet', age: 27, offensePos: 'TE' };
  const roster = [keeper, normalCut, injPlayer];
  const lockedIdentities = new Set(['cole|kmet|27|te||']);

  // Existing DB rows with stale 'Cut' or 'Protected' on the injury pickup are consumed (not orphaned)
  const rawFromDb = {
    'josh|allen|29|qb||': 'Protected',
    'bench|guy|27|wr||': 'Cut',
    'cole|kmet|27|te||': 'Cut',
  };

  // Coach mode: locked player omitted from selections, counts, and payload; toggle rejected
  const coachMerged = mergeCutsWithRoster(roster, rawFromDb, {
    lockedIdentities,
    allowLockedOverrides: false,
  });
  assert.equal(coachMerged.orphanedPlayers.length, 0);
  assert.equal('cole|kmet|27|te||' in coachMerged.selections, false);
  assert.equal(
    resolveEffectiveCutStatus(injPlayer, coachMerged.selections, {
      lockedIdentities,
      allowLockedOverrides: false,
    }),
    null,
  );
  assert.deepEqual(
    countCutSelections(roster, coachMerged.selections, coachMerged.orphanedPlayers, {
      lockedIdentities,
      allowLockedOverrides: false,
    }),
    { protected: 1, pullback: 0, cut: 1 },
  );
  assert.deepEqual(
    buildCutsPostPayload(roster, coachMerged.selections, coachMerged.orphanedPlayers, {
      lockedIdentities,
      allowLockedOverrides: false,
    }),
    [
      { identity: 'josh|allen|29|qb||', status: 'protected' },
      { identity: 'bench|guy|27|wr||', status: 'cut' },
    ],
  );

  for (const targetStatus of ['protected', 'pullback', 'cut'] as const) {
    const blocked = validateAndApplyCutToggle({
      roster,
      selections: coachMerged.selections,
      orphanedPlayers: [],
      config: DEFAULT_CFG,
      playerIdentity: 'cole|kmet|27|te||',
      targetStatus,
      lockedIdentities,
      allowLockedOverrides: false,
    });
    assert.equal(blocked.ok, false);
  }

  // Commissioner mode: unmarked by default, can override to protected/pullback, and clear back to unmarked
  const commishMerged = mergeCutsWithRoster(roster, rawFromDb, {
    lockedIdentities,
    allowLockedOverrides: true,
  });
  assert.equal('cole|kmet|27|te||' in commishMerged.selections, false);

  const overrideProt = validateAndApplyCutToggle({
    roster,
    selections: commishMerged.selections,
    orphanedPlayers: [],
    config: DEFAULT_CFG,
    playerIdentity: 'cole|kmet|27|te||',
    targetStatus: 'protected',
    lockedIdentities,
    allowLockedOverrides: true,
  });
  assert.equal(overrideProt.ok, true);
  if (overrideProt.ok) {
    assert.equal(overrideProt.nextStatus, 'protected');
    assert.deepEqual(
      countCutSelections(roster, overrideProt.nextSelections, [], {
        lockedIdentities,
        allowLockedOverrides: true,
      }),
      { protected: 2, pullback: 0, cut: 1 },
    );
    assert.deepEqual(
      buildCutsPostPayload(roster, overrideProt.nextSelections, [], {
        lockedIdentities,
        allowLockedOverrides: true,
      }),
      [
        { identity: 'josh|allen|29|qb||', status: 'protected' },
        { identity: 'bench|guy|27|wr||', status: 'cut' },
        { identity: 'cole|kmet|27|te||', status: 'protected' },
      ],
    );

    // Clicking 'cut' (Clear) clears the commissioner override back to unmarked
    const cleared = validateAndApplyCutToggle({
      roster,
      selections: overrideProt.nextSelections,
      orphanedPlayers: [],
      config: DEFAULT_CFG,
      playerIdentity: 'cole|kmet|27|te||',
      targetStatus: 'cut',
      lockedIdentities,
      allowLockedOverrides: true,
    });
    assert.equal(cleared.ok, true);
    if (cleared.ok) {
      assert.equal(cleared.nextStatus, null);
      assert.equal('cole|kmet|27|te||' in cleared.nextSelections, false);
    }
  }
});
