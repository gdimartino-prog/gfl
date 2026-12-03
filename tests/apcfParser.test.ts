import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKED_RECORD_SIZE,
  CITY_SLOT_SIZE,
  SLOTS_PER_DIVISION,
  TEAM_RECORD_SIZE,
  PLAYER_RECORD_SIZE,
  MAX_TEAM_ROSTER_SLOTS,
  FREE_AGENT_OWNER_BYTE,
  parseDivisions,
  parseTeams,
  parseSked,
  pickLatestSeasonDir,
  validateApcfPayload,
  parseTeamShortcodes,
  parsePlayerRecord,
  parseTeamRosterFile,
  parseFreeAgentsFile,
  buildApcfPlayersCsv,
  inferSeasonYear,
  parseApcfBinaryBundle,
} from '../lib/apcfParser';

function buildCityBuffer(entries: { div: number; slot: number; name: string }[]): Buffer {
  const buf = Buffer.alloc(4 * SLOTS_PER_DIVISION * CITY_SLOT_SIZE, 0x20);
  for (const e of entries) {
    const off = (e.div * SLOTS_PER_DIVISION + (e.slot - 1)) * CITY_SLOT_SIZE;
    buf.write(e.name.slice(0, CITY_SLOT_SIZE).padEnd(CITY_SLOT_SIZE, ' '), off, 'latin1');
  }
  return buf;
}

function buildSkedRecord(opts: {
  status: 'P' | 'U';
  week: number;
  homeId: number;
  roadId: number;
  score: string;
}): Buffer {
  const rec = Buffer.alloc(SKED_RECORD_SIZE, 0x20);
  rec[0] = opts.status.charCodeAt(0);
  rec[1] = opts.week;
  rec[2] = opts.homeId;
  rec[3] = 0x48; // 'H'
  rec[4] = opts.roadId;
  rec[5] = 0x48;
  rec.write(opts.score.slice(0, 5).padEnd(5, ' '), 6, 'latin1');
  return rec;
}

test('parseDivisions strips quotes and whitespace', () => {
  const divs = parseDivisions('"East"\r\n"Central"\r\n"West"\r\n""\r\n');
  assert.deepEqual(divs.slice(0, 4), ['East', 'Central', 'West', '']);
});

test('parseTeams decodes (div << 4) | slot IDs and skips empty divisions', () => {
  const cityBuf = buildCityBuffer([
    { div: 0, slot: 1, name: 'Old Bridge' },
    { div: 0, slot: 5, name: 'Amalfi' },
    { div: 1, slot: 1, name: 'Fur Peace' },
    { div: 2, slot: 2, name: 'Vico' },
    { div: 3, slot: 1, name: 'Injuries' }, // div 3 is "" -> skipped
  ]);
  const map = parseTeams(cityBuf, ['East', 'Central', 'West', '']);
  assert.equal(map.size, 4);
  assert.deepEqual(map.get(0x01), { id: 0x01, name: 'Old Bridge', division: 'East' });
  assert.deepEqual(map.get(0x05), { id: 0x05, name: 'Amalfi', division: 'East' });
  assert.deepEqual(map.get(0x11), { id: 0x11, name: 'Fur Peace', division: 'Central' });
  assert.deepEqual(map.get(0x22), { id: 0x22, name: 'Vico', division: 'West' });
  assert.equal(map.get(0x31), undefined);
});

test('parseSked decodes road/home scores and computes W-L-T and Pts/Opp', () => {
  const cityBuf = buildCityBuffer([
    { div: 0, slot: 5, name: 'Amalfi' },
    { div: 2, slot: 1, name: 'Satriale' },
    { div: 1, slot: 1, name: 'Fur Peace' },
  ]);
  const teamMap = parseTeams(cityBuf, ['East', 'Central', 'West']);

  // Week 11: Amalfi (road 0x05) @ Satriale (home 0x21), score 38-6
  // Week 12: Satriale (road 0x21) @ Fur Peace (home 0x11), tie 14-14
  // Week 13: Fur Peace (road 0x11) @ Amalfi (home 0x05), unplayed
  const skedBuf = Buffer.concat([
    buildSkedRecord({ status: 'P', week: 11, homeId: 0x21, roadId: 0x05, score: '38-6' }),
    buildSkedRecord({ status: 'P', week: 12, homeId: 0x11, roadId: 0x21, score: '14-14' }),
    buildSkedRecord({ status: 'U', week: 13, homeId: 0x05, roadId: 0x11, score: '' }),
  ]);

  const parsed = parseSked(skedBuf, teamMap);
  assert.equal(parsed.games.length, 3);
  assert.equal(parsed.playedCount, 2);
  assert.equal(parsed.unplayedCount, 1);

  assert.deepEqual(parsed.games[0], {
    week: 11,
    status: 'P',
    roadTeam: 'Amalfi',
    homeTeam: 'Satriale',
    roadScore: 38,
    homeScore: 6,
  });
  assert.deepEqual(parsed.games[2], {
    week: 13,
    status: 'U',
    roadTeam: 'Fur Peace',
    homeTeam: 'Amalfi',
    roadScore: null,
    homeScore: null,
  });

  const byName = new Map(parsed.standings.map(s => [s.team, s]));
  assert.deepEqual(byName.get('Amalfi'), {
    team: 'Amalfi', division: 'East', wins: 1, losses: 0, ties: 0, offPts: 38, defPts: 6,
  });
  assert.deepEqual(byName.get('Satriale'), {
    team: 'Satriale', division: 'West', wins: 0, losses: 1, ties: 1, offPts: 20, defPts: 52,
  });
  assert.deepEqual(byName.get('Fur Peace'), {
    team: 'Fur Peace', division: 'Central', wins: 0, losses: 0, ties: 1, offPts: 14, defPts: 14,
  });
});

test('parseSked rejects unknown team IDs and malformed played scores', () => {
  const cityBuf = buildCityBuffer([{ div: 0, slot: 1, name: 'Amalfi' }]);
  const teamMap = parseTeams(cityBuf, ['East']);

  assert.throws(
    () => parseSked(buildSkedRecord({ status: 'U', week: 1, homeId: 0x01, roadId: 0x99, score: '' }), teamMap),
    /Unknown team ID/,
  );
  assert.throws(
    () => parseSked(buildSkedRecord({ status: 'P', week: 1, homeId: 0x01, roadId: 0x01, score: 'bad' }), teamMap),
    /Invalid score/,
  );
});

test('pickLatestSeasonDir selects highest GFL<YEAR> and ignores non-standard folders', () => {
  const pick = pickLatestSeasonDir([
    'Archive',
    'GFL2025',
    'GFL2026 - With Cut teams',
    'GFL2026',
    'GFL2027',
    'Game Install',
  ]);
  assert.deepEqual(pick, { folder: 'GFL2027', year: 2027 });
  assert.equal(pickLatestSeasonDir(['Archive', 'GFL2026 - Backup']), null);
});

test('validateApcfPayload validates valid payloads and rejects malformed inputs', () => {
  const valid = validateApcfPayload({
    year: 2026,
    games: [
      { week: 1, status: 'P', roadTeam: 'Amalfi', homeTeam: 'Satriale', roadScore: 38, homeScore: 6 },
      { week: 2, status: 'U', roadTeam: 'Satriale', homeTeam: 'Amalfi', roadScore: null, homeScore: null },
    ],
    standings: [
      { team: 'Amalfi', division: 'East', wins: 1, losses: 0, ties: 0, offPts: 38, defPts: 6 },
    ],
  });
  assert.equal(valid.ok, true);

  assert.equal(validateApcfPayload({ year: 1999, games: [], standings: [] }).ok, false);
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 19, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'P', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: 7 }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: 10, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'Amalfi', homeTeam: 'amalfi', roadScore: null, homeScore: null }],
      standings: [{ team: 'Amalfi', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
      playersCsv: 'team,first,last,age,offense\nOBG,Dak,Prescott,32,QB\n',
    }).ok,
    true,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
      playersCsv: '   ',
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
      playersCsv: 'team,first,last,age,offense\n',
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
      playersCsv: 'foo,bar\n1,2\n',
    }).ok,
    false,
  );
  assert.equal(
    validateApcfPayload({
      year: 2026,
      games: [{ week: 1, status: 'U', roadTeam: 'A', homeTeam: 'B', roadScore: null, homeScore: null }],
      standings: [{ team: 'A', division: 'East', wins: 0, losses: 0, ties: 0, offPts: 0, defPts: 0 }],
      playersCsv: 'x'.repeat(3_000_001),
    }).ok,
    false,
  );
});

test('parseTeams and parseSked strip NUL-byte padding cleanly', () => {
  const cityBuf = Buffer.alloc(4 * SLOTS_PER_DIVISION * CITY_SLOT_SIZE, 0x00);
  cityBuf.write('Amalfi\0garbage', 0, 'latin1');
  cityBuf.write('Vico\0\0\0', SLOTS_PER_DIVISION * CITY_SLOT_SIZE, 'latin1');
  const map = parseTeams(cityBuf, ['East', 'West']);
  assert.equal(map.get(0x01)?.name, 'Amalfi');
  assert.equal(map.get(0x11)?.name, 'Vico');

  const rec = Buffer.alloc(SKED_RECORD_SIZE, 0x00);
  rec[0] = 'P'.charCodeAt(0);
  rec[1] = 1;
  rec[2] = 0x11;
  rec[4] = 0x01;
  rec.write('21-14\0', 6, 'latin1');
  const parsed = parseSked(rec, map);
  assert.equal(parsed.games[0].roadScore, 21);
  assert.equal(parsed.games[0].homeScore, 14);
});

function buildPlayerRec(opts: {
  ownerByte: number;
  name: string;
  age: number;
  offense?: string;
  defense?: string;
  special?: string;
  uniform?: number;
  salary?: number;
  rushYards?: number;
  rushLong?: number;
  receiving?: number;
}) {
  const rec = Buffer.alloc(PLAYER_RECORD_SIZE, 0x00);
  rec[0] = opts.uniform ?? 4;
  rec[2] = opts.ownerByte;
  rec.write(opts.name, 10, 'latin1');
  rec[40] = opts.age;
  rec.write(opts.offense ?? '', 50, 'latin1');
  rec.write(opts.defense ?? '', 55, 'latin1');
  rec.write(opts.special ?? '', 60, 'latin1');
  rec.writeUInt16LE(opts.salary ?? 500, 96);
  rec.writeInt16LE(opts.rushYards ?? 0, 106);
  rec.writeInt8(opts.rushLong ?? 0, 109);
  rec[558] = opts.receiving ?? 0;
  return rec;
}

test('parseTeamShortcodes extracts 3-byte shortcodes and falls back to city name', () => {
  const cityBuf = buildCityBuffer([
    { div: 0, slot: 1, name: 'Old Bridge' },
    { div: 0, slot: 5, name: 'Amalfi' },
  ]);
  const teamMap = parseTeams(cityBuf, ['East']);
  const teamsBuf = Buffer.alloc(16 * TEAM_RECORD_SIZE, 0x00);
  teamsBuf.write('OBG', 0 * TEAM_RECORD_SIZE + 52, 'latin1');
  // Leave Amalfi (slot 5 -> index 4) blank to test fallback
  const shorts = parseTeamShortcodes(teamsBuf, teamMap);
  assert.equal(shorts.get(0x01), 'OBG');
  assert.equal(shorts.get(0x05), 'Amalfi');
});

test('parseTeamRosterFile decodes active slots, negative yards, 10+ ratings, and ignores cut/post-75 records', () => {
  const active = buildPlayerRec({
    ownerByte: 1,
    name: 'Smith-Njigba,Jaxon',
    age: 24,
    offense: 'WR',
    uniform: 11,
    salary: 9500,
    rushYards: -7,
    rushLong: -4,
    receiving: 11,
  });
  const cutPlayer = buildPlayerRec({
    ownerByte: 0,
    name: 'Cut,Player',
    age: 26,
    offense: 'RB',
  });
  const beyond75 = buildPlayerRec({
    ownerByte: 1,
    name: 'NonPlayer,Coach',
    age: 50,
    offense: 'QB',
  });

  const fb3 = Buffer.concat([
    active,
    cutPlayer,
    Buffer.alloc((MAX_TEAM_ROSTER_SLOTS - 2) * PLAYER_RECORD_SIZE, 0x00),
    beyond75,
  ]);
  const rows = parseTeamRosterFile(fb3, 'AFL');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].team, 'AFL');
  assert.equal(rows[0].first, 'Jaxon');
  assert.equal(rows[0].last, 'Smith-Njigba');
  assert.equal(rows[0].offense, 'WR');
  assert.equal(rows[0].salary, '9500');
  assert.equal(rows[0].rushYards, '-7');
  assert.equal(rows[0].rushLong, '-4');
  assert.equal(rows[0].receiving, '10+');
});

test('parseFreeAgentsFile includes only 0xff owner records and buildApcfPlayersCsv escapes RFC4180 cells', () => {
  const fa = buildPlayerRec({
    ownerByte: FREE_AGENT_OWNER_BYTE,
    name: 'Doe, John "Ace"',
    age: 25,
    defense: 'LB',
  });
  const signed = buildPlayerRec({
    ownerByte: 0,
    name: 'Signed,Guy',
    age: 28,
    defense: 'CB',
  });
  const agents = Buffer.concat([fa, signed]);
  const faRows = parseFreeAgentsFile(agents);
  assert.equal(faRows.length, 1);
  assert.equal(faRows[0].team, 'FA');
  assert.equal(faRows[0].last, 'Doe');
  assert.equal(faRows[0].first, 'John "Ace"');

  const csv = buildApcfPlayersCsv(faRows);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('team,first,last,age,offense,defense,special,'));
  assert.ok(lines[1].includes('"John ""Ace"""'));
});

function toOffsetUint8Array(buf: Buffer, byteOffset = 16): Uint8Array {
  const backing = new ArrayBuffer(buf.length + byteOffset + 8);
  const view = new Uint8Array(backing, byteOffset, buf.length);
  view.set(buf);
  return view;
}

test('pure Uint8Array views with non-zero byteOffset decode identically to Buffer', () => {
  const cityBuf = buildCityBuffer([
    { div: 0, slot: 1, name: 'Old Bridge' },
    { div: 1, slot: 1, name: 'Fur Peace' },
  ]);
  const teamMap = parseTeams(toOffsetUint8Array(cityBuf, 13), ['East', 'Central']);
  assert.equal(teamMap.get(0x01)?.name, 'Old Bridge');
  assert.equal(teamMap.get(0x11)?.name, 'Fur Peace');

  const skedBuf = buildSkedRecord({ status: 'P', week: 3, homeId: 0x01, roadId: 0x11, score: '24-17' });
  const parsedSked = parseSked(toOffsetUint8Array(skedBuf, 21), teamMap);
  assert.equal(parsedSked.games[0].roadTeam, 'Fur Peace');
  assert.equal(parsedSked.games[0].homeTeam, 'Old Bridge');
  assert.equal(parsedSked.games[0].roadScore, 24);
  assert.equal(parsedSked.games[0].homeScore, 17);

  const teamsBuf = Buffer.alloc(16 * TEAM_RECORD_SIZE, 0x00);
  teamsBuf.write('OBG', 0 * TEAM_RECORD_SIZE + 52, 'latin1');
  const shorts = parseTeamShortcodes(toOffsetUint8Array(teamsBuf, 9), teamMap);
  assert.equal(shorts.get(0x01), 'OBG');

  const rec = buildPlayerRec({
    ownerByte: 1,
    name: 'Smith-Njigba,Jaxon',
    age: 24,
    offense: 'WR',
    uniform: 11,
    salary: 9500,
    rushYards: -7,
    rushLong: -4,
    receiving: 11,
  });

  const singleRow = parsePlayerRecord(toOffsetUint8Array(rec, 16), 'OBG');
  assert.ok(singleRow);
  assert.equal(singleRow.salary, '9500');
  assert.equal(singleRow.rushYards, '-7');
  assert.equal(singleRow.rushLong, '-4');
  assert.equal(singleRow.receiving, '10+');

  const rosterRows = parseTeamRosterFile(toOffsetUint8Array(rec, 19), 'OBG');
  assert.equal(rosterRows.length, 1);
  assert.equal(rosterRows[0].salary, '9500');

  const faRec = buildPlayerRec({
    ownerByte: FREE_AGENT_OWNER_BYTE,
    name: 'Agent,Free',
    age: 27,
    defense: 'CB',
  });
  const faRows = parseFreeAgentsFile(toOffsetUint8Array(faRec, 11));
  assert.equal(faRows.length, 1);
  assert.equal(faRows[0].team, 'FA');
  assert.equal(faRows[0].last, 'Agent');
});

test('parseApcfBinaryBundle handles full mixed-case folders, partial folders, and missing required files', () => {
  const cityBuf = buildCityBuffer([
    { div: 0, slot: 1, name: 'Old Bridge' },
    { div: 1, slot: 1, name: 'Fur Peace' },
  ]);
  const skedBuf = buildSkedRecord({ status: 'P', week: 1, homeId: 0x01, roadId: 0x11, score: '17-20' });
  const teamsBuf = Buffer.alloc(32 * TEAM_RECORD_SIZE, 0x00);
  teamsBuf.write('OBG', 0 * TEAM_RECORD_SIZE + 52, 'latin1');
  teamsBuf.write('FPR', 16 * TEAM_RECORD_SIZE + 52, 'latin1');

  const obgPlayer = buildPlayerRec({ ownerByte: 1, name: 'Prescott,Dak', age: 32, offense: 'QB', salary: 8000 });
  const fprPlayer = buildPlayerRec({ ownerByte: 1, name: 'Chase,JaMarr', age: 25, offense: 'WR', salary: 9000 });
  const faPlayer = buildPlayerRec({ ownerByte: FREE_AGENT_OWNER_BYTE, name: 'Tucker,Justin', age: 35, special: 'K', salary: 1200 });

  const fullFiles = new Map<string, Uint8Array>([
    ['division', new Uint8Array(Buffer.from('"East"\r\n"Central"\r\n', 'latin1'))],
    ['City', toOffsetUint8Array(cityBuf, 7)],
    ['SKED', toOffsetUint8Array(skedBuf, 5)],
    ['teams', toOffsetUint8Array(teamsBuf, 3)],
    ['agents', toOffsetUint8Array(faPlayer, 11)],
    ['fb3.1', toOffsetUint8Array(obgPlayer, 13)],
    ['FB3.17', toOffsetUint8Array(fprPlayer, 17)],
  ]);

  const fullResult = parseApcfBinaryBundle(fullFiles);
  assert.equal(fullResult.teams.length, 2);
  assert.equal(fullResult.games.length, 1);
  assert.equal(fullResult.playedCount, 1);
  assert.equal(fullResult.players.available, true);
  if (fullResult.players.available) {
    assert.equal(fullResult.players.rosteredCount, 2);
    assert.equal(fullResult.players.freeAgentCount, 1);
    assert.equal(fullResult.players.totalCount, 3);
    assert.ok(fullResult.players.playersCsv.includes('OBG,Dak,Prescott'));
    assert.ok(fullResult.players.playersCsv.includes('FPR,JaMarr,Chase'));
    assert.ok(fullResult.players.playersCsv.includes('FA,Justin,Tucker'));
  }

  const partialFiles = new Map<string, Uint8Array>([
    ['DIVISION', new Uint8Array(Buffer.from('"East"\r\n"Central"\r\n', 'latin1'))],
    ['CITY', toOffsetUint8Array(cityBuf, 4)],
    ['SKED', toOffsetUint8Array(skedBuf, 4)],
  ]);
  const partialResult = parseApcfBinaryBundle(partialFiles);
  assert.equal(partialResult.games.length, 1);
  assert.equal(partialResult.players.available, false);
  if (!partialResult.players.available) {
    assert.ok(partialResult.players.missingFiles.includes('TEAMS'));
    assert.ok(partialResult.players.missingFiles.includes('AGENTS'));
    assert.ok(partialResult.players.missingFiles.includes('FB3.1'));
  }

  const missingSked = new Map<string, Uint8Array>([
    ['DIVISION', new Uint8Array(Buffer.from('"East"\r\n', 'latin1'))],
    ['CITY', toOffsetUint8Array(cityBuf, 4)],
  ]);
  assert.throws(() => parseApcfBinaryBundle(missingSked), /SKED/);
});

test('inferSeasonYear extracts valid 4-digit season years and rejects invalid inputs', () => {
  assert.equal(inferSeasonYear('GFL2026'), 2026);
  assert.equal(inferSeasonYear('Season_2027_Final'), 2027);
  assert.equal(inferSeasonYear('NoYear'), null);
  assert.equal(inferSeasonYear('GFL1995'), null);
});
