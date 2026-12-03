export const SKED_RECORD_SIZE = 350;
export const CITY_SLOT_SIZE = 15;
export const SLOTS_PER_DIVISION = 16;
export const MAX_SLOT_PER_DIVISION = 15;
export const TEAM_RECORD_SIZE = 420;
export const PLAYER_RECORD_SIZE = 700;
export const MAX_TEAM_ROSTER_SLOTS = 75;
export const FREE_AGENT_OWNER_BYTE = 0xff;

export interface ApcfTeamInfo {
  id: number;
  name: string;
  division: string;
}

export interface ApcfGame {
  week: number;
  status: 'P' | 'U';
  roadTeam: string;
  homeTeam: string;
  roadScore: number | null;
  homeScore: number | null;
}

export interface ApcfStanding {
  team: string;
  division: string;
  wins: number;
  losses: number;
  ties: number;
  offPts: number;
  defPts: number;
}

export interface ApcfParseResult {
  teams: ApcfTeamInfo[];
  games: ApcfGame[];
  standings: ApcfStanding[];
  playedCount: number;
  unplayedCount: number;
}

export interface ApcfSyncPayload {
  year: number;
  games: ApcfGame[];
  standings: ApcfStanding[];
  playersCsv?: string;
}

const LATIN1_DECODER = new TextDecoder('iso-8859-1');

function cleanFixedString(buf: Uint8Array, start: number, end: number): string {
  return LATIN1_DECODER.decode(buf.subarray(start, end)).split('\0')[0].trim();
}

export function parseDivisions(divisionContent: string): string[] {
  return divisionContent
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^"+|"+$/g, '').trim());
}

export function parseTeams(cityBuffer: Uint8Array, divisions: string[]): Map<number, ApcfTeamInfo> {
  const result = new Map<number, ApcfTeamInfo>();
  const divCount = Math.floor(cityBuffer.length / (SLOTS_PER_DIVISION * CITY_SLOT_SIZE));

  for (let div = 0; div < divCount; div++) {
    const division = (divisions[div] || '').trim();
    if (!division) continue;

    for (let slot = 1; slot <= MAX_SLOT_PER_DIVISION; slot++) {
      const offset = (div * SLOTS_PER_DIVISION + (slot - 1)) * CITY_SLOT_SIZE;
      const name = cleanFixedString(cityBuffer, offset, offset + CITY_SLOT_SIZE);
      if (!name) continue;

      const id = (div << 4) | slot;
      result.set(id, { id, name, division });
    }
  }

  return result;
}

export function parseSked(skedBuffer: Uint8Array, teamMap: Map<number, ApcfTeamInfo>): ApcfParseResult {
  const standingsMap = new Map<number, ApcfStanding>();
  for (const [id, info] of teamMap) {
    standingsMap.set(id, {
      team: info.name,
      division: info.division,
      wins: 0,
      losses: 0,
      ties: 0,
      offPts: 0,
      defPts: 0,
    });
  }

  const games: ApcfGame[] = [];
  let playedCount = 0;
  let unplayedCount = 0;

  for (let off = 0; off + 13 <= skedBuffer.length; off += SKED_RECORD_SIZE) {
    const statusChar = String.fromCharCode(skedBuffer[off]);
    if (statusChar !== 'P' && statusChar !== 'U') {
      throw new Error(`Unexpected SKED status byte 0x${skedBuffer[off].toString(16)} at offset ${off}`);
    }

    const week = skedBuffer[off + 1];
    if (!Number.isInteger(week) || week < 1 || week > 18) {
      throw new Error(`Unexpected SKED week ${week} at offset ${off}`);
    }

    const homeId = skedBuffer[off + 2];
    const roadId = skedBuffer[off + 4];
    const home = teamMap.get(homeId);
    const road = teamMap.get(roadId);
    if (!home || !road) {
      throw new Error(
        `Unknown team ID in SKED at offset ${off}: road=0x${roadId.toString(16)}, home=0x${homeId.toString(16)}`,
      );
    }

    const scoreRaw = cleanFixedString(skedBuffer, off + 6, off + 11);
    let roadScore: number | null = null;
    let homeScore: number | null = null;

    if (statusChar === 'P') {
      const scoreMatch = scoreRaw.match(/^(\d+)\s*-\s*(\d+)$/);
      if (!scoreMatch) {
        throw new Error(`Invalid score "${scoreRaw}" for played game at offset ${off}`);
      }
      roadScore = parseInt(scoreMatch[1], 10);
      homeScore = parseInt(scoreMatch[2], 10);

      const roadStanding = standingsMap.get(roadId)!;
      const homeStanding = standingsMap.get(homeId)!;
      roadStanding.offPts += roadScore;
      roadStanding.defPts += homeScore;
      homeStanding.offPts += homeScore;
      homeStanding.defPts += roadScore;

      if (roadScore > homeScore) {
        roadStanding.wins += 1;
        homeStanding.losses += 1;
      } else if (homeScore > roadScore) {
        homeStanding.wins += 1;
        roadStanding.losses += 1;
      } else {
        roadStanding.ties += 1;
        homeStanding.ties += 1;
      }
      playedCount += 1;
    } else {
      unplayedCount += 1;
    }

    games.push({
      week,
      status: statusChar,
      roadTeam: road.name,
      homeTeam: home.name,
      roadScore,
      homeScore,
    });
  }

  return {
    teams: Array.from(teamMap.values()),
    games,
    standings: Array.from(standingsMap.values()),
    playedCount,
    unplayedCount,
  };
}

export function pickLatestSeasonDir(dirNames: string[]): { folder: string; year: number } | null {
  let best: { folder: string; year: number } | null = null;
  for (const folder of dirNames) {
    const match = folder.match(/^GFL(\d{4})$/i);
    if (!match) continue;
    const year = parseInt(match[1], 10);
    if (!best || year > best.year) {
      best = { folder, year };
    }
  }
  return best;
}

function isValidTeamName(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 100;
}

function isIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

export function validateApcfPayload(
  body: unknown,
): { ok: true; data: ApcfSyncPayload } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Payload must be a JSON object' };
  }

  const obj = body as Record<string, unknown>;
  if (!isIntInRange(obj.year, 2000, 2100)) {
    return { ok: false, error: 'year must be an integer between 2000 and 2100' };
  }
  if (!Array.isArray(obj.games) || obj.games.length < 1 || obj.games.length > 300) {
    return { ok: false, error: 'games must be an array of 1..300 items' };
  }
  if (!Array.isArray(obj.standings) || obj.standings.length < 1 || obj.standings.length > 64) {
    return { ok: false, error: 'standings must be an array of 1..64 items' };
  }

  const games: ApcfGame[] = [];
  for (let i = 0; i < obj.games.length; i++) {
    const raw = obj.games[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `games[${i}] must be an object` };
    }
    const g = raw as Record<string, unknown>;
    if (!isIntInRange(g.week, 1, 18)) {
      return { ok: false, error: `games[${i}].week must be an integer 1..18` };
    }
    if (g.status !== 'P' && g.status !== 'U') {
      return { ok: false, error: `games[${i}].status must be 'P' or 'U'` };
    }
    if (!isValidTeamName(g.roadTeam) || !isValidTeamName(g.homeTeam)) {
      return { ok: false, error: `games[${i}] roadTeam and homeTeam must be non-empty strings <= 100 chars` };
    }
    const roadTeam = g.roadTeam.trim();
    const homeTeam = g.homeTeam.trim();
    if (roadTeam.toLowerCase() === homeTeam.toLowerCase()) {
      return { ok: false, error: `games[${i}] roadTeam and homeTeam must differ` };
    }
    if (g.status === 'U') {
      if (g.roadScore !== null || g.homeScore !== null) {
        return { ok: false, error: `games[${i}] unplayed game must have null scores` };
      }
      games.push({ week: g.week, status: 'U', roadTeam, homeTeam, roadScore: null, homeScore: null });
    } else {
      if (!isIntInRange(g.roadScore, 0, 200) || !isIntInRange(g.homeScore, 0, 200)) {
        return { ok: false, error: `games[${i}] played game must have integer scores 0..200` };
      }
      games.push({ week: g.week, status: 'P', roadTeam, homeTeam, roadScore: g.roadScore, homeScore: g.homeScore });
    }
  }

  const standings: ApcfStanding[] = [];
  for (let i = 0; i < obj.standings.length; i++) {
    const raw = obj.standings[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `standings[${i}] must be an object` };
    }
    const s = raw as Record<string, unknown>;
    if (!isValidTeamName(s.team)) {
      return { ok: false, error: `standings[${i}].team must be a non-empty string <= 100 chars` };
    }
    if (typeof s.division !== 'string' || s.division.trim().length === 0 || s.division.trim().length > 50) {
      return { ok: false, error: `standings[${i}].division must be a non-empty string <= 50 chars` };
    }
    if (
      !isIntInRange(s.wins, 0, 30) ||
      !isIntInRange(s.losses, 0, 30) ||
      !isIntInRange(s.ties, 0, 30)
    ) {
      return { ok: false, error: `standings[${i}] wins/losses/ties must be integers 0..30` };
    }
    if (!isIntInRange(s.offPts, 0, 2000) || !isIntInRange(s.defPts, 0, 2000)) {
      return { ok: false, error: `standings[${i}] offPts/defPts must be integers 0..2000` };
    }
    standings.push({
      team: s.team.trim(),
      division: s.division.trim(),
      wins: s.wins,
      losses: s.losses,
      ties: s.ties,
      offPts: s.offPts,
      defPts: s.defPts,
    });
  }

  let playersCsv: string | undefined;
  if (obj.playersCsv !== undefined) {
    if (
      typeof obj.playersCsv !== 'string' ||
      obj.playersCsv.trim().length === 0 ||
      obj.playersCsv.length > 3_000_000
    ) {
      return { ok: false, error: 'playersCsv must be a non-empty string <= 3MB' };
    }
    const csvLines = obj.playersCsv
      .split(/\r?\n/)
      .filter(l => l.trim().length > 0);
    if (csvLines.length < 2) {
      return {
        ok: false,
        error: 'playersCsv must include header (first, last, offense/defense/special) and at least one player row',
      };
    }
    const headers = csvLines[0].split(',').map(h => h.trim().toLowerCase());
    const hasIdentityCols =
      headers.includes('first') &&
      headers.includes('last') &&
      (headers.includes('offense') || headers.includes('defense') || headers.includes('special'));
    if (!hasIdentityCols) {
      return {
        ok: false,
        error: 'playersCsv must include header (first, last, offense/defense/special) and at least one player row',
      };
    }
    playersCsv = obj.playersCsv;
  }

  return {
    ok: true,
    data: {
      year: obj.year,
      games,
      standings,
      ...(playersCsv !== undefined ? { playersCsv } : {}),
    },
  };
}

export interface ApcfPlayerRow {
  team: string;
  first: string;
  last: string;
  age: string;
  offense: string;
  defense: string;
  special: string;
  uniform: string;
  runBlock: string;
  passBlock: string;
  runDefense: string;
  passDefense: string;
  passRush: string;
  totalDefense: string;
  breakaway: string;
  shortYardage: string;
  audible: string;
  pressure: string;
  receiving: string;
  durability: string;
  salary: string;
  games: string;
  rushAttempts: string;
  rushYards: string;
  rushLong: string;
  rushTd: string;
  receptions: string;
  receivingYards: string;
  receivingTd: string;
  receivingLong: string;
  passAttempts: string;
  completions: string;
  passYards: string;
  passInterceptions: string;
  passTd: string;
  interceptions: string;
  tackles: string;
  sacks: string;
  stuffs: string;
  fieldGoalAttempts: string;
  fieldGoalsMade: string;
  fieldGoalsLong: string;
  extraPointAttempts: string;
  extraPointsMade: string;
  punts: string;
  puntYards: string;
  puntLong: string;
  puntInside20: string;
}

export function parseTeamShortcodes(
  teamsBuffer: Uint8Array,
  teamMap: Map<number, ApcfTeamInfo>,
): Map<number, string> {
  const shortMap = new Map<number, string>();
  for (const [id, info] of teamMap) {
    const div = id >> 4;
    const slot = id & 0x0f;
    const off = (div * SLOTS_PER_DIVISION + (slot - 1)) * TEAM_RECORD_SIZE;
    let short = '';
    if (off >= 0 && off + 55 <= teamsBuffer.length) {
      short = cleanFixedString(teamsBuffer, off + 52, off + 55);
    }
    shortMap.set(id, short || info.name);
  }
  return shortMap;
}

export function parsePlayerRecord(rec: Uint8Array, teamCode: string): ApcfPlayerRow | null {
  if (rec.length < PLAYER_RECORD_SIZE) return null;

  const fullName = cleanFixedString(rec, 10, 30);
  if (!fullName) return null;

  const offense = cleanFixedString(rec, 50, 55);
  const defense = cleanFixedString(rec, 55, 60);
  const special = cleanFixedString(rec, 60, 65);
  if (!offense && !defense && !special) return null;

  const commaIdx = fullName.indexOf(',');
  const last = commaIdx >= 0 ? fullName.slice(0, commaIdx).trim() : fullName;
  const first = commaIdx >= 0 ? fullName.slice(commaIdx + 1).trim() : '';

  const fmtRating = (v: number) => (v > 10 ? '10+' : String(v));
  const view = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);

  return {
    team: teamCode,
    first,
    last,
    age: String(rec[40]),
    offense,
    defense,
    special,
    uniform: String(rec[0]),
    runBlock: fmtRating(rec[554]),
    passBlock: fmtRating(rec[555]),
    runDefense: fmtRating(rec[551]),
    passDefense: fmtRating(rec[553]),
    passRush: fmtRating(rec[552]),
    totalDefense: fmtRating(rec[556]),
    breakaway: String(rec[609]),
    shortYardage: String(rec[608]),
    audible: String(rec[611]),
    pressure: String(rec[612]),
    receiving: fmtRating(rec[558]),
    durability: String(rec[610]),
    salary: String(view.getUint16(96, true)),
    games: String(rec[100]),
    rushAttempts: String(view.getUint16(104, true)),
    rushYards: String(view.getInt16(106, true)),
    rushLong: String(view.getInt8(109)),
    rushTd: String(rec[108]),
    receptions: String(rec[115]),
    receivingYards: String(view.getInt16(116, true)),
    receivingTd: String(rec[120]),
    receivingLong: String(view.getInt8(118)),
    passAttempts: String(view.getUint16(126, true)),
    completions: String(view.getUint16(128, true)),
    passYards: String(view.getInt16(130, true)),
    passInterceptions: String(rec[133]),
    passTd: String(rec[132]),
    interceptions: String(rec[149]),
    tackles: String(rec[139]),
    sacks: String(rec[145]),
    stuffs: String(rec[140]),
    fieldGoalAttempts: String(rec[171]),
    fieldGoalsMade: String(rec[172]),
    fieldGoalsLong: String(rec[173]),
    extraPointAttempts: String(rec[169]),
    extraPointsMade: String(rec[170]),
    punts: String(rec[178]),
    puntYards: String(view.getUint16(179, true)),
    puntLong: String(rec[181]),
    puntInside20: String(rec[188]),
  };
}

export function parseTeamRosterFile(fb3Buffer: Uint8Array, teamCode: string): ApcfPlayerRow[] {
  const rows: ApcfPlayerRow[] = [];
  for (let slot = 0; slot < MAX_TEAM_ROSTER_SLOTS; slot++) {
    const start = slot * PLAYER_RECORD_SIZE;
    if (start + PLAYER_RECORD_SIZE > fb3Buffer.length) break;
    const rec = fb3Buffer.subarray(start, start + PLAYER_RECORD_SIZE);
    // Inactive/cut slots in FB3.<id> have rec[2] === 0.
    if (rec[2] === 0) continue;
    const row = parsePlayerRecord(rec, teamCode);
    if (row) rows.push(row);
  }
  return rows;
}

export function parseFreeAgentsFile(agentsBuffer: Uint8Array): ApcfPlayerRow[] {
  const rows: ApcfPlayerRow[] = [];
  for (let off = 0; off + PLAYER_RECORD_SIZE <= agentsBuffer.length; off += PLAYER_RECORD_SIZE) {
    const rec = agentsBuffer.subarray(off, off + PLAYER_RECORD_SIZE);
    // Unsigned free agents in AGENTS have rec[2] === 0xff; rostered players have 0x00.
    if (rec[2] !== FREE_AGENT_OWNER_BYTE) continue;
    const row = parsePlayerRecord(rec, 'FA');
    if (row) rows.push(row);
  }
  return rows;
}

function csvCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

const APCF_PLAYER_CSV_HEADERS = [
  'team', 'first', 'last', 'age', 'offense', 'defense', 'special', 'uniform',
  'run block', 'pass block', 'run defense', 'pass defense', 'pass rush', 'total defense',
  'breakaway', 'short yardage', 'audible', 'pressure', 'receiving', 'durability',
  'salary', 'games', 'rush attempts', 'rush yards', 'rush long', 'rush TD',
  'receptions', 'receiving yards', 'receiving TD', 'receiving long',
  'pass attempts', 'completions', 'pass yards', 'pass interceptions', 'pass TD',
  'interceptions', 'tackles', 'sacks', 'stuffs',
  'field goal attempts', 'field goals made', 'field goals long',
  'extra point attempts', 'extra points made',
  'punts', 'punt yards', 'punt long', 'punt inside 20',
] as const;

export function buildApcfPlayersCsv(players: ApcfPlayerRow[]): string {
  const lines = [APCF_PLAYER_CSV_HEADERS.join(',')];
  for (const p of players) {
    lines.push([
      p.team, p.first, p.last, p.age, p.offense, p.defense, p.special, p.uniform,
      p.runBlock, p.passBlock, p.runDefense, p.passDefense, p.passRush, p.totalDefense,
      p.breakaway, p.shortYardage, p.audible, p.pressure, p.receiving, p.durability,
      p.salary, p.games, p.rushAttempts, p.rushYards, p.rushLong, p.rushTd,
      p.receptions, p.receivingYards, p.receivingTd, p.receivingLong,
      p.passAttempts, p.completions, p.passYards, p.passInterceptions, p.passTd,
      p.interceptions, p.tackles, p.sacks, p.stuffs,
      p.fieldGoalAttempts, p.fieldGoalsMade, p.fieldGoalsLong,
      p.extraPointAttempts, p.extraPointsMade,
      p.punts, p.puntYards, p.puntLong, p.puntInside20,
    ].map(csvCell).join(','));
  }
  return lines.join('\n');
}

export const APCF_NEEDED_FILE_RE = /^(DIVISION|CITY|SKED|TEAMS|AGENTS|FB3\.\d+)$/i;

export function inferSeasonYear(folderName: string): number | null {
  const match = folderName.match(/(\d{4})/);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  return year >= 2000 && year <= 2100 ? year : null;
}

export interface ApcfBundlePlayersAvailable {
  available: true;
  rosteredCount: number;
  freeAgentCount: number;
  totalCount: number;
  playersCsv: string;
}

export interface ApcfBundlePlayersMissing {
  available: false;
  missingFiles: string[];
}

export interface ApcfBinaryBundleResult extends ApcfParseResult {
  players: ApcfBundlePlayersAvailable | ApcfBundlePlayersMissing;
}

export function parseApcfBinaryBundle(files: Map<string, Uint8Array>): ApcfBinaryBundleResult {
  const upperFiles = new Map<string, Uint8Array>();
  for (const [name, bytes] of files) {
    upperFiles.set(name.toUpperCase(), bytes);
  }

  const missingRequired = ['DIVISION', 'CITY', 'SKED'].filter(k => !upperFiles.has(k));
  if (missingRequired.length > 0) {
    throw new Error(`Missing required APCF file(s): ${missingRequired.join(', ')}`);
  }

  const divisions = parseDivisions(LATIN1_DECODER.decode(upperFiles.get('DIVISION')!));
  const teamMap = parseTeams(upperFiles.get('CITY')!, divisions);
  if (teamMap.size === 0) {
    throw new Error('No teams found in CITY/DIVISION files');
  }

  const parsed = parseSked(upperFiles.get('SKED')!, teamMap);

  const missingPlayerFiles: string[] = [];
  if (!upperFiles.has('TEAMS')) missingPlayerFiles.push('TEAMS');
  if (!upperFiles.has('AGENTS')) missingPlayerFiles.push('AGENTS');
  for (const [id] of teamMap) {
    const fbKey = `FB3.${id}`;
    if (!upperFiles.has(fbKey)) missingPlayerFiles.push(fbKey);
  }

  if (missingPlayerFiles.length > 0) {
    return {
      ...parsed,
      players: {
        available: false,
        missingFiles: missingPlayerFiles,
      },
    };
  }

  const shortMap = parseTeamShortcodes(upperFiles.get('TEAMS')!, teamMap);
  const allPlayers: ApcfPlayerRow[] = [];
  let rosteredCount = 0;

  for (const [id, info] of teamMap) {
    const short = shortMap.get(id) || info.name;
    const teamPlayers = parseTeamRosterFile(upperFiles.get(`FB3.${id}`)!, short);
    rosteredCount += teamPlayers.length;
    allPlayers.push(...teamPlayers);
  }

  const faPlayers = parseFreeAgentsFile(upperFiles.get('AGENTS')!);
  allPlayers.push(...faPlayers);

  return {
    ...parsed,
    players: {
      available: true,
      rosteredCount,
      freeAgentCount: faPlayers.length,
      totalCount: allPlayers.length,
      playersCsv: buildApcfPlayersCsv(allPlayers),
    },
  };
}
