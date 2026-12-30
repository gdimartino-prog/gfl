export type GflRating = number | '10+' | null;

export type GflPosGroup =
  | 'QB'
  | 'RB'
  | 'WR'
  | 'TE'
  | 'OL'
  | 'DL'
  | 'LB'
  | 'DB'
  | 'K'
  | 'P'
  | 'OTHER';

export interface AvgBlockResult {
  value: number;
  isPlus: boolean;
  display: string;
}

export interface GflStats {
  games: number | null;
  completions: number | null;
  passAttempts: number | null;
  passYards: number | null;
  passTd: number | null;
  passInt: number | null;
  rushAttempts: number | null;
  rushYards: number | null;
  rushLong: number | null;
  rushTd: number | null;
  receptions: number | null;
  receivingYards: number | null;
  receivingLong: number | null;
  receivingTd: number | null;
  tackles: number | null;
  sacks: number | null;
  stuffs: number | null;
  interceptions: number | null;
  fgMade: number | null;
  fgAttempts: number | null;
  fgLong: number | null;
  xpMade: number | null;
  xpAttempts: number | null;
  punts: number | null;
  puntYards: number | null;
  puntLong: number | null;
  puntInside20: number | null;
  runBlock: GflRating;
  passBlock: GflRating;
  totalDefense: GflRating;
  runDefense: GflRating;
  passDefense: GflRating;
  passRush: GflRating;
  receiving: GflRating;
  shortYardage: number | null;
  breakaway: number | null;
  audible: number | null;
  pressure: number | null;
  uniform: string | null;
  years: number | null;
}

export function parseStatNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') {
    return null;
  }
  const str = String(raw).trim();
  if (str === '' || str === '—' || str === '-' || str === 'N/A' || str === 'n/a') {
    return null;
  }
  const n = Number(str);
  if (!Number.isFinite(n)) {
    return null;
  }
  return n;
}

export function parseRating(raw: unknown): GflRating {
  if (raw === null || raw === undefined) {
    return null;
  }
  const str = String(raw).trim();
  if (str === '' || str === '—' || str === 'N/A' || str === 'n/a') {
    return null;
  }
  if (str === '10+') {
    return '10+';
  }
  const n = Number(str);
  if (!Number.isFinite(n)) {
    return null;
  }
  if (n > 10) {
    return '10+';
  }
  return n;
}

export function ratingSortValue(r: GflRating): number | null {
  if (r === '10+') {
    return 11;
  }
  if (typeof r === 'number') {
    return r;
  }
  return null;
}

export function formatRating(r: GflRating): string {
  if (r === null) {
    return '—';
  }
  if (r === '10+') {
    return '10+';
  }
  return String(r);
}

export function computeAvgBlock(
  runBlock: GflRating,
  passBlock: GflRating,
): AvgBlockResult | null {
  if (runBlock === null || passBlock === null) {
    return null;
  }
  if (runBlock === '10+' && passBlock === '10+') {
    return { value: 11, isPlus: true, display: '10+' };
  }
  if (runBlock === '10+' || passBlock === '10+') {
    const n = runBlock === '10+' ? (passBlock as number) : (runBlock as number);
    const avg = (11 + n) / 2;
    return { value: avg, isPlus: true, display: `${avg.toFixed(1)}+` };
  }
  const avg = (runBlock + passBlock) / 2;
  return { value: avg, isPlus: false, display: avg.toFixed(1) };
}

export function compareNullableNumbers(
  a: number | null,
  b: number | null,
  dir: 'asc' | 'desc',
): number {
  if (a === null && b === null) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return dir === 'desc' ? b - a : a - b;
}

export function compareAvgBlock(
  a: AvgBlockResult | null,
  b: AvgBlockResult | null,
  dir: 'asc' | 'desc',
): number {
  if (a === null && b === null) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  const diff = dir === 'desc' ? b.value - a.value : a.value - b.value;
  if (diff !== 0) {
    return diff;
  }
  if (a.isPlus !== b.isPlus) {
    return a.isPlus ? -1 : 1;
  }
  return 0;
}

export function formatRatio(
  num: number | null,
  den: number | null,
  isPct = false,
): { value: number | null; display: string } {
  if (num === null || den === null || den === 0) {
    return { value: null, display: '—' };
  }
  const value = isPct ? (num / den) * 100 : num / den;
  const display = isPct ? `${value.toFixed(1)}%` : value.toFixed(1);
  return { value, display };
}

export function normalizeGflStats(
  scouting: Record<string, string | number> | null | undefined,
): GflStats {
  const lower: Record<string, string | number> = Object.create(null);
  if (scouting && typeof scouting === 'object') {
    for (const [key, value] of Object.entries(scouting)) {
      lower[key.toLowerCase()] = value;
    }
  }
  const getRaw = (key: string): string | number | undefined =>
    lower[key.toLowerCase()];

  return {
    games: parseStatNumber(getRaw('games')),
    completions: parseStatNumber(getRaw('completions')),
    passAttempts: parseStatNumber(getRaw('pass attempts')),
    passYards: parseStatNumber(getRaw('pass yards')),
    passTd: parseStatNumber(getRaw('pass TD')),
    passInt: parseStatNumber(getRaw('pass interceptions')),
    rushAttempts: parseStatNumber(getRaw('rush attempts')),
    rushYards: parseStatNumber(getRaw('rush yards')),
    rushLong: parseStatNumber(getRaw('rush long')),
    rushTd: parseStatNumber(getRaw('rush TD')),
    receptions: parseStatNumber(getRaw('receptions')),
    receivingYards: parseStatNumber(getRaw('receiving yards')),
    receivingLong: parseStatNumber(getRaw('receiving long')),
    receivingTd: parseStatNumber(getRaw('receiving TD')),
    tackles: parseStatNumber(getRaw('tackles')),
    sacks: parseStatNumber(getRaw('sacks')),
    stuffs: parseStatNumber(getRaw('stuffs')),
    interceptions: parseStatNumber(getRaw('interceptions')),
    fgMade: parseStatNumber(getRaw('field goals made')),
    fgAttempts: parseStatNumber(getRaw('field goal attempts')),
    fgLong: parseStatNumber(getRaw('field goals long')),
    xpMade: parseStatNumber(getRaw('extra points made')),
    xpAttempts: parseStatNumber(getRaw('extra point attempts')),
    punts: parseStatNumber(getRaw('punts')),
    puntYards: parseStatNumber(getRaw('punt yards')),
    puntLong: parseStatNumber(getRaw('punt long')),
    puntInside20: parseStatNumber(getRaw('punt inside 20')),
    runBlock: parseRating(getRaw('run block')),
    passBlock: parseRating(getRaw('pass block')),
    totalDefense: parseRating(getRaw('total defense')),
    runDefense: parseRating(getRaw('run defense')),
    passDefense: parseRating(getRaw('pass defense')),
    passRush: parseRating(getRaw('pass rush')),
    receiving: parseRating(getRaw('receiving')),
    shortYardage: parseStatNumber(getRaw('short yardage')),
    breakaway: parseStatNumber(getRaw('breakaway')),
    audible: parseStatNumber(getRaw('audible')),
    pressure: parseStatNumber(getRaw('pressure')),
    uniform: (() => { const v = getRaw('uniform'); if (v === undefined || v === null) return null; const s = String(v).trim(); return s === '' || s === '—' || s === 'N/A' || s === 'n/a' ? null : s; })(),
    years: parseStatNumber(getRaw('years')),
  };
}

export function gflPosGroup(
  offense: string | null | undefined,
  defense: string | null | undefined,
  special: string | null | undefined,
  position: string | null | undefined,
): GflPosGroup {
  const fields = [offense, defense, special, position];
  for (const field of fields) {
    if (!field) {
      continue;
    }
    const tokens = String(field).toUpperCase().split(/[-/]/);
    for (const rawToken of tokens) {
      const token = rawToken.trim();
      switch (token) {
        case 'QB':
          return 'QB';
        case 'RB':
        case 'HB':
        case 'FB':
          return 'RB';
        case 'WR':
          return 'WR';
        case 'TE':
          return 'TE';
        case 'OL':
        case 'OT':
        case 'OG':
        case 'C':
        case 'G':
        case 'T':
        case 'OC':
          return 'OL';
        case 'DL':
        case 'DE':
        case 'DT':
        case 'NT':
          return 'DL';
        case 'LB':
        case 'ILB':
        case 'OLB':
        case 'MLB':
          return 'LB';
        case 'DB':
        case 'CB':
        case 'S':
        case 'SS':
        case 'FS':
        case 'SAF':
          return 'DB';
        case 'K':
          return 'K';
        case 'P':
          return 'P';
        default:
          break;
      }
    }
  }
  return 'OTHER';
}

export function defPosRank(
  defense: string | null | undefined,
  position: string | null | undefined,
): number {
  const raw = (defense || position || '').toUpperCase();
  const tokens = raw.split(/[-/]/);
  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (token === 'DL' || token === 'DE' || token === 'DT' || token === 'NT') {
      return 0;
    }
    if (token === 'LB' || token === 'ILB' || token === 'OLB' || token === 'MLB') {
      return 1;
    }
    if (token === 'DB' || token === 'CB' || token === 'S' || token === 'SS' || token === 'FS' || token === 'SAF') {
      return 2;
    }
  }
  return 3;
}

export function parseSalaryNumber(
  salary: string | number | null | undefined,
): number | null {
  if (salary === null || salary === undefined) {
    return null;
  }
  const cleaned = String(salary).replace(/[$,]/g, '').trim();
  if (cleaned === '' || cleaned === 'N/A' || cleaned === 'n/a' || cleaned === '—') {
    return null;
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n)) {
    return null;
  }
  return n;
}

export function formatSalary(
  salary: string | number | null | undefined,
): string {
  const n = parseSalaryNumber(salary);
  if (n === null || n <= 0) {
    return '—';
  }
  return `$${n}`;
}

export function computeAverageAge(
  ages: Array<string | number | null | undefined>,
): string | null {
  let sum = 0;
  let count = 0;
  for (const age of ages) {
    if (age === null || age === undefined || age === '') {
      continue;
    }
    const n = Number(age);
    if (!Number.isFinite(n) || n <= 0) {
      continue;
    }
    sum += n;
    count += 1;
  }
  if (count === 0) {
    return null;
  }
  return (sum / count).toFixed(1);
}
