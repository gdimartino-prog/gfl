'use client';

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpDown,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Newspaper,
  ExternalLink,
  SlidersHorizontal,
  X,
  Lock,
} from 'lucide-react';
import {
  GflStats,
  GflRating,
  GflPosGroup,
  computeAvgBlock,
  compareAvgBlock,
  compareNullableNumbers,
  ratingSortValue,
  formatRating,
  formatRatio,
  gflPosGroup,
  defPosRank,
  parseSalaryNumber,
  formatSalary,
  parseStatNumber,
  computeAverageAge,
} from '@/lib/gflRosterStats';
import {
  CutStatus,
  CutStatusFilter,
  CUT_STATUS_SORT_RANK,
  getCutPlayerIdentity,
  isPlayerCutLocked,
  resolveEffectiveCutStatus,
} from '@/lib/cutSelections';
import { CutStatusToggle } from '@/components/CutStatusControls';

export interface GflRosterPlayer {
  identity: string;
  name?: string;
  first?: string;
  last?: string;
  age?: string | number | null;
  offensePos?: string | null;
  defensePos?: string | null;
  specialPos?: string | null;
  position?: string | null;
  pos?: string;
  isIR?: boolean;
  salary?: string | number | null;
  dur?: string | number | null;
  espnId?: string | null;
  nflTeam?: string | null;
  gflStats?: GflStats;
}

export interface GflRosterCutsProps {
  selections: Record<string, CutStatus>;
  lockedIdentities: Set<string>;
  statusFilter: CutStatusFilter;
  canEdit: boolean;
  onToggle: (playerIdentity: string, status: CutStatus) => void;
}

export interface GflRosterTablesProps {
  roster: GflRosterPlayer[];
  searchTerm: string;
  newsIds: Set<string>;
  canEdit: boolean;
  tradeBlock: Set<string>;
  onToggleTradeBlock: (p: GflRosterPlayer) => void;
  cuts?: GflRosterCutsProps;
}

type SortDir = 'asc' | 'desc';
interface SortState { key: string; dir: SortDir; }

interface ColumnDef {
  key: string;
  label: string;
  title?: string;
  align?: 'left' | 'right';
  extra?: boolean;
  render: (p: GflRosterPlayer) => string;
  compare: (a: GflRosterPlayer, b: GflRosterPlayer, dir: SortDir) => number;
}

function displayName(p: GflRosterPlayer): string {
  if (p.name) return p.name;
  const fl = `${p.first ?? ''} ${p.last ?? ''}`.trim();
  if (fl) return fl;
  const parts = (p.identity ?? '').split('|');
  return `${parts[0] ?? ''} ${parts[1] ?? ''}`.trim() || p.identity || 'Unknown';
}

function posString(p: GflRosterPlayer): string {
  return p.pos || p.position || [p.offensePos, p.defensePos, p.specialPos].filter(Boolean).join('/') || '??';
}

function fmtNum(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : String(v);
}

function numCol(key: string, label: string, get: (p: GflRosterPlayer) => number | null, title?: string): ColumnDef {
  return {
    key, label, title, align: 'right',
    render: (p) => fmtNum(get(p)),
    compare: (a, b, dir) => compareNullableNumbers(get(a), get(b), dir),
  };
}
function ratingCol(key: string, label: string, get: (p: GflRosterPlayer) => GflRating, title?: string): ColumnDef {
  return {
    key, label, title, align: 'right',
    render: (p) => formatRating(get(p)),
    compare: (a, b, dir) => compareNullableNumbers(ratingSortValue(get(a)), ratingSortValue(get(b)), dir),
  };
}
function ratioCol(key: string, label: string, num: (p: GflRosterPlayer) => number | null, den: (p: GflRosterPlayer) => number | null, isPct = false, title?: string): ColumnDef {
  return {
    key, label, title, align: 'right',
    render: (p) => formatRatio(num(p), den(p), isPct).display,
    compare: (a, b, dir) => compareNullableNumbers(formatRatio(num(a), den(a), isPct).value, formatRatio(num(b), den(b), isPct).value, dir),
  };
}
const sOf = (p: GflRosterPlayer) => p.gflStats;
const gpCol = (): ColumnDef => numCol('games', 'GP', (p) => sOf(p)?.games ?? null);
const ageCol = (): ColumnDef => numCol('age', 'Age', (p) => parseStatNumber(p.age));
const durCol = (): ColumnDef => numCol('dur', 'Dur', (p) => parseStatNumber(p.dur));
const salCol = (): ColumnDef => ({
  key: 'salary', label: 'Sal', align: 'right',
  render: (p) => formatSalary(p.salary),
  compare: (a, b, dir) => compareNullableNumbers(parseSalaryNumber(a.salary), parseSalaryNumber(b.salary), dir),
});
const avgBlockCol = (): ColumnDef => ({
  key: 'avgBlock', label: 'AvgB', align: 'right',
  render: (p) => { const r = computeAvgBlock(sOf(p)?.runBlock ?? null, sOf(p)?.passBlock ?? null); return r ? r.display : '—'; },
  compare: (a, b, dir) => compareAvgBlock(
    computeAvgBlock(sOf(a)?.runBlock ?? null, sOf(a)?.passBlock ?? null),
    computeAvgBlock(sOf(b)?.runBlock ?? null, sOf(b)?.passBlock ?? null), dir),
});
const rblk = (): ColumnDef => ratingCol('runBlock', 'RBlk', (p) => sOf(p)?.runBlock ?? null);
const pblk = (): ColumnDef => ratingCol('passBlock', 'PBlk', (p) => sOf(p)?.passBlock ?? null);
const brk = (): ColumnDef => numCol('breakaway', 'Brk', (p) => sOf(p)?.breakaway ?? null);
const shy = (): ColumnDef => numCol('shortYardage', 'ShYd', (p) => sOf(p)?.shortYardage ?? null);
const aud = (): ColumnDef => numCol('audible', 'Aud', (p) => sOf(p)?.audible ?? null);
const pres = (): ColumnDef => numCol('pressure', 'Pres', (p) => sOf(p)?.pressure ?? null);
const rcv = (): ColumnDef => ratingCol('receiving', 'Rcv', (p) => sOf(p)?.receiving ?? null);

const POS_BADGE_COLORS: Record<GflPosGroup, string> = {
  QB: 'bg-blue-100 text-blue-800', RB: 'bg-green-100 text-green-800',
  WR: 'bg-purple-100 text-purple-800', TE: 'bg-yellow-100 text-yellow-800',
  OL: 'bg-slate-100 text-slate-700', DL: 'bg-red-100 text-red-800',
  LB: 'bg-orange-100 text-orange-800', DB: 'bg-pink-100 text-pink-800',
  K: 'bg-teal-100 text-teal-800', P: 'bg-cyan-100 text-cyan-800',
  OTHER: 'bg-slate-100 text-slate-700',
};

function PosBadge({ p }: { p: GflRosterPlayer }) {
  const label = posString(p);
  const group: GflPosGroup = gflPosGroup(p.offensePos, p.defensePos, p.specialPos, p.position || p.pos);
  return <span className={`inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${POS_BADGE_COLORS[group]}`}>{label}</span>;
}
function qbColumns(): ColumnDef[] {
  return [
    numCol('passYards', 'PYds', (p) => sOf(p)?.passYards ?? null, 'Passing Yards'),
    numCol('passTd', 'PTD', (p) => sOf(p)?.passTd ?? null, 'Passing TDs'),
    numCol('completions', 'Cmp', (p) => sOf(p)?.completions ?? null),
    numCol('passAttempts', 'Att', (p) => sOf(p)?.passAttempts ?? null),
    ratioCol('cmpPct', 'Cmp%', (p) => sOf(p)?.completions ?? null, (p) => sOf(p)?.passAttempts ?? null, true),
    numCol('passInt', 'INT', (p) => sOf(p)?.passInt ?? null),
    numCol('rushAttempts', 'RAtt', (p) => sOf(p)?.rushAttempts ?? null, 'Rush Attempts'),
    numCol('rushYards', 'RYds', (p) => sOf(p)?.rushYards ?? null, 'Rushing Yards'),
    numCol('rushTd', 'RTD', (p) => sOf(p)?.rushTd ?? null, 'Rushing TDs'),
    gpCol(), ageCol(), durCol(), salCol(),
    { ...rblk(), extra: true }, { ...pblk(), extra: true }, { ...brk(), extra: true },
    { ...shy(), extra: true }, { ...aud(), extra: true }, { ...pres(), extra: true },
  ];
}
function rbColumns(): ColumnDef[] {
  return [
    numCol('rushYards', 'RYds', (p) => sOf(p)?.rushYards ?? null, 'Rushing Yards'),
    numCol('rushAttempts', 'RAtt', (p) => sOf(p)?.rushAttempts ?? null, 'Rush Attempts'),
    ratioCol('ypc', 'YPC', (p) => sOf(p)?.rushYards ?? null, (p) => sOf(p)?.rushAttempts ?? null),
    numCol('rushLong', 'Lng', (p) => sOf(p)?.rushLong ?? null, 'Long Rush'),
    numCol('rushTd', 'RTD', (p) => sOf(p)?.rushTd ?? null, 'Rushing TDs'),
    numCol('receptions', 'Rec', (p) => sOf(p)?.receptions ?? null),
    numCol('receivingYards', 'RcYd', (p) => sOf(p)?.receivingYards ?? null, 'Receiving Yards'),
    numCol('receivingTd', 'RcTD', (p) => sOf(p)?.receivingTd ?? null, 'Receiving TDs'),
    gpCol(), ageCol(), durCol(), salCol(),
    { ...rblk(), extra: true }, { ...pblk(), extra: true }, { ...rcv(), extra: true },
    { ...brk(), extra: true }, { ...shy(), extra: true },
  ];
}
function wrTeColumns(): ColumnDef[] {
  return [
    numCol('receivingYards', 'RcYd', (p) => sOf(p)?.receivingYards ?? null, 'Receiving Yards'),
    numCol('receptions', 'Rec', (p) => sOf(p)?.receptions ?? null),
    ratioCol('ypr', 'YPR', (p) => sOf(p)?.receivingYards ?? null, (p) => sOf(p)?.receptions ?? null),
    numCol('receivingLong', 'Lng', (p) => sOf(p)?.receivingLong ?? null, 'Long Reception'),
    numCol('receivingTd', 'RcTD', (p) => sOf(p)?.receivingTd ?? null, 'Receiving TDs'),
    { ...rcv() },
    numCol('rushAttempts', 'RAtt', (p) => sOf(p)?.rushAttempts ?? null, 'Rush Attempts'),
    numCol('rushYards', 'RYds', (p) => sOf(p)?.rushYards ?? null, 'Rushing Yards'),
    gpCol(), ageCol(), durCol(), salCol(),
    { ...rblk(), extra: true }, { ...pblk(), extra: true },
    { ...numCol('rushTd', 'RTD', (p) => sOf(p)?.rushTd ?? null, 'Rush TDs'), extra: true },
    { ...brk(), extra: true }, { ...shy(), extra: true },
  ];
}
function olColumns(): ColumnDef[] {
  return [
    avgBlockCol(), rblk(), pblk(), shy(), gpCol(), ageCol(), durCol(), salCol(),
    { ...brk(), extra: true }, { ...aud(), extra: true }, { ...pres(), extra: true },
  ];
}
function defColumns(): ColumnDef[] {
  return [
    ratingCol('totalDefense', 'TDef', (p) => sOf(p)?.totalDefense ?? null),
    ratingCol('runDefense', 'RDef', (p) => sOf(p)?.runDefense ?? null),
    ratingCol('passDefense', 'PDef', (p) => sOf(p)?.passDefense ?? null),
    ratingCol('passRush', 'PRsh', (p) => sOf(p)?.passRush ?? null),
    numCol('tackles', 'Tkl', (p) => sOf(p)?.tackles ?? null),
    numCol('sacks', 'Sks', (p) => sOf(p)?.sacks ?? null),
    numCol('stuffs', 'Stf', (p) => sOf(p)?.stuffs ?? null),
    numCol('interceptions', 'INT', (p) => sOf(p)?.interceptions ?? null),
    gpCol(), ageCol(), durCol(), salCol(),
    { ...aud(), extra: true }, { ...pres(), extra: true }, { ...brk(), extra: true },
  ];
}
function kColumns(): ColumnDef[] {
  return [
    numCol('fgMade', 'FGM', (p) => sOf(p)?.fgMade ?? null),
    numCol('fgAttempts', 'FGA', (p) => sOf(p)?.fgAttempts ?? null),
    ratioCol('fgPct', 'FG%', (p) => sOf(p)?.fgMade ?? null, (p) => sOf(p)?.fgAttempts ?? null, true),
    numCol('fgLong', 'Lng', (p) => sOf(p)?.fgLong ?? null, 'Long Field Goal'),
    numCol('xpMade', 'XPM', (p) => sOf(p)?.xpMade ?? null),
    numCol('xpAttempts', 'XPA', (p) => sOf(p)?.xpAttempts ?? null),
    ratioCol('xpPct', 'XP%', (p) => sOf(p)?.xpMade ?? null, (p) => sOf(p)?.xpAttempts ?? null, true),
    gpCol(), ageCol(), durCol(), salCol(),
    { ...rblk(), extra: true }, { ...pblk(), extra: true }, { ...brk(), extra: true }, { ...shy(), extra: true },
  ];
}
function pColumns(): ColumnDef[] {
  return [
    numCol('punts', 'Punts', (p) => sOf(p)?.punts ?? null),
    numCol('puntYards', 'Yds', (p) => sOf(p)?.puntYards ?? null),
    ratioCol('puntAvg', 'Avg', (p) => sOf(p)?.puntYards ?? null, (p) => sOf(p)?.punts ?? null),
    numCol('puntLong', 'Lng', (p) => sOf(p)?.puntLong ?? null, 'Long Punt'),
    numCol('puntInside20', 'In20', (p) => sOf(p)?.puntInside20 ?? null, 'Punts Inside 20'),
    gpCol(), ageCol(), durCol(), salCol(),
    { ...rblk(), extra: true }, { ...pblk(), extra: true }, { ...brk(), extra: true }, { ...shy(), extra: true },
  ];
}
function otherColumns(): ColumnDef[] {
  return [
    gpCol(), ageCol(), durCol(), salCol(),
    { ...rblk(), extra: true }, { ...pblk(), extra: true },
    { ...ratingCol('totalDefense', 'TDef', (p) => sOf(p)?.totalDefense ?? null), extra: true },
    { ...brk(), extra: true }, { ...shy(), extra: true },
  ];
}
interface SectionDef { title: string; groups: GflPosGroup[]; columns: () => ColumnDef[]; defaultSort: SortState; }
const SECTIONS: SectionDef[] = [
  { title: 'Quarterbacks', groups: ['QB'], columns: qbColumns, defaultSort: { key: 'passYards', dir: 'desc' } },
  { title: 'Running Backs', groups: ['RB'], columns: rbColumns, defaultSort: { key: 'rushYards', dir: 'desc' } },
  { title: 'Wide Receivers', groups: ['WR'], columns: wrTeColumns, defaultSort: { key: 'receivingYards', dir: 'desc' } },
  { title: 'Tight Ends', groups: ['TE'], columns: wrTeColumns, defaultSort: { key: 'receivingYards', dir: 'desc' } },
  { title: 'Offensive Line', groups: ['OL'], columns: olColumns, defaultSort: { key: 'avgBlock', dir: 'desc' } },
  { title: 'Defense', groups: ['DL', 'LB', 'DB'], columns: defColumns, defaultSort: { key: 'defPos', dir: 'asc' } },
  { title: 'Kickers', groups: ['K'], columns: kColumns, defaultSort: { key: 'fgMade', dir: 'desc' } },
  { title: 'Punters', groups: ['P'], columns: pColumns, defaultSort: { key: 'punts', dir: 'desc' } },
  { title: 'Other', groups: ['OTHER'], columns: otherColumns, defaultSort: { key: 'name', dir: 'asc' } },
];
function ExpandedCard({ p }: { p: GflRosterPlayer }) {
  const s = sOf(p);
  const name = displayName(p);
  const group: GflPosGroup = gflPosGroup(p.offensePos, p.defensePos, p.specialPos, p.position || p.pos);
  const years = s?.years ?? null;
  const ageVal = parseStatNumber(p.age);
  const durVal = parseStatNumber(p.dur);
  type RatingEntry = { label: string; value: GflRating | number | null; isRating: boolean };
  const allRatings: RatingEntry[] = [
    { label: 'Run Block', value: s?.runBlock ?? null, isRating: true },
    { label: 'Pass Block', value: s?.passBlock ?? null, isRating: true },
    { label: 'Receiving', value: s?.receiving ?? null, isRating: true },
    { label: 'Total Def', value: s?.totalDefense ?? null, isRating: true },
    { label: 'Run Def', value: s?.runDefense ?? null, isRating: true },
    { label: 'Pass Def', value: s?.passDefense ?? null, isRating: true },
    { label: 'Pass Rush', value: s?.passRush ?? null, isRating: true },
    { label: 'Breakaway', value: s?.breakaway ?? null, isRating: false },
    { label: 'Short Ydg', value: s?.shortYardage ?? null, isRating: false },
    { label: 'Audible', value: s?.audible ?? null, isRating: false },
    { label: 'Pressure', value: s?.pressure ?? null, isRating: false },
  ];
  const relevant: Record<GflPosGroup, string[]> = {
    QB: ['Run Block', 'Pass Block', 'Receiving', 'Breakaway', 'Short Ydg', 'Audible', 'Pressure'],
    RB: ['Run Block', 'Pass Block', 'Receiving', 'Breakaway', 'Short Ydg', 'Audible', 'Pressure'],
    WR: ['Run Block', 'Pass Block', 'Receiving', 'Breakaway', 'Short Ydg', 'Audible', 'Pressure'],
    TE: ['Run Block', 'Pass Block', 'Receiving', 'Breakaway', 'Short Ydg', 'Audible', 'Pressure'],
    OL: ['Run Block', 'Pass Block', 'Short Ydg'],
    DL: ['Total Def', 'Run Def', 'Pass Def', 'Pass Rush'],
    LB: ['Total Def', 'Run Def', 'Pass Def', 'Pass Rush'],
    DB: ['Total Def', 'Run Def', 'Pass Def', 'Pass Rush'],
    K: ['Run Block', 'Pass Block', 'Breakaway', 'Short Ydg'],
    P: ['Run Block', 'Pass Block', 'Breakaway', 'Short Ydg'],
    OTHER: [],
  };
  const rel = relevant[group] ?? [];
  const ratings = allRatings.filter((r) => rel.includes(r.label) || (r.value !== null && r.value !== 0));
  const pill = (label: string, value: string) => (
    <span key={label} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white border border-slate-200 text-[10px] font-bold text-slate-700">
      <span className="text-slate-600 uppercase tracking-wider">{label}</span> {value}
    </span>
  );
  const numericStats: Array<[string, number | null]> = [
    ['Pass Yds', s?.passYards ?? null], ['Pass TD', s?.passTd ?? null], ['Cmp', s?.completions ?? null],
    ['Att', s?.passAttempts ?? null], ['INT', s?.passInt ?? null],
    ['Rush Yds', s?.rushYards ?? null], ['Rush Att', s?.rushAttempts ?? null], ['Rush TD', s?.rushTd ?? null], ['Rush Long', s?.rushLong ?? null],
    ['Rec', s?.receptions ?? null], ['Rec Yds', s?.receivingYards ?? null], ['Rec TD', s?.receivingTd ?? null], ['Rec Long', s?.receivingLong ?? null],
    ['Tackles', s?.tackles ?? null], ['Sacks', s?.sacks ?? null], ['Stuffs', s?.stuffs ?? null],
    ['Ints', s?.interceptions ?? null], ['FG Made', s?.fgMade ?? null], ['FG Att', s?.fgAttempts ?? null], ['FG Long', s?.fgLong ?? null],
    ['XP Made', s?.xpMade ?? null], ['XP Att', s?.xpAttempts ?? null],
    ['Punts', s?.punts ?? null], ['Punt Yds', s?.puntYards ?? null], ['Punt In 20', s?.puntInside20 ?? null], ['Punt Long', s?.puntLong ?? null],
  ];
  const secondary = numericStats.filter(([, v]) => v !== null && v !== 0);
  const nz = (v: number | null | undefined) => v !== null && v !== undefined && v !== 0;
  const isDefenseGroup = group === 'DL' || group === 'LB' || group === 'DB';
  const hasCrossCategory =
    (group !== 'QB' && (nz(s?.passYards) || nz(s?.passTd) || nz(s?.completions) || nz(s?.passAttempts) || nz(s?.passInt))) ||
    ((group === 'WR' || group === 'TE') && (nz(s?.rushTd) || nz(s?.rushLong))) ||
    (!isDefenseGroup && (nz(s?.tackles) || nz(s?.sacks) || nz(s?.stuffs) || nz(s?.interceptions))) ||
    (group !== 'K' && (nz(s?.fgMade) || nz(s?.fgAttempts) || nz(s?.fgLong) || nz(s?.xpMade) || nz(s?.xpAttempts))) ||
    (group !== 'P' && (nz(s?.punts) || nz(s?.puntYards) || nz(s?.puntLong) || nz(s?.puntInside20)));
  const metaItems: Array<[string, string]> = [];
  if (s?.uniform) metaItems.push(['Uniform', s.uniform]);
  if (years !== null && years !== undefined) metaItems.push(['Years', String(years)]);
  if (ageVal !== null) metaItems.push(['Age', String(ageVal)]);
  if (durVal !== null) metaItems.push(['Dur', String(durVal)]);
  if (formatSalary(p.salary) !== '—') metaItems.push(['Salary', formatSalary(p.salary)]);
  if (s?.games !== null && s?.games !== undefined) metaItems.push(['Games', String(s.games)]);
  const isDual = Boolean((p.offensePos && p.defensePos) || (p.offensePos && p.specialPos) || (p.defensePos && p.specialPos));
  return (
    <div className="sticky left-0 max-w-[calc(100vw-4.5rem)] sm:max-w-[calc(100vw-6.5rem)] lg:max-w-full px-4 py-4 bg-slate-50 border-t border-slate-200 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-black uppercase tracking-wider text-slate-900">{name}</span>
        <PosBadge p={p} />
        {metaItems.map(([k, v]) => (
          <span key={k} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white border border-slate-200 text-[10px] font-bold text-slate-700">
            <span className="text-slate-600 uppercase tracking-wider">{k}</span> {v}
          </span>
        ))}
        <a href={`https://www.google.com/search?q=${encodeURIComponent(name)}`} target="_blank" rel="noopener noreferrer"
          aria-label={`Google search for ${name}`}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white border border-slate-200 text-[10px] font-bold text-slate-700 hover:border-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
          <ExternalLink size={11} /> Google Search
        </a>
      </div>
      {ratings.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {ratings.map((r) => (
            <div key={r.label} className="flex items-center justify-between px-3 py-2 rounded-xl bg-white border border-slate-200">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">{r.label}</span>
              <span className="text-xs font-black text-slate-900">{r.isRating ? formatRating(r.value as GflRating) : String(r.value)}</span>
            </div>
          ))}
        </div>
      )}
      {(isDual || hasCrossCategory) && secondary.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {secondary.map(([label, v]) => pill(label, String(v)))}
        </div>
      )}
    </div>
  );
}

function SectionTable({
  section, players, showFullRatings, newsIds, canEdit, tradeBlock, onToggleTradeBlock, cuts,
  expandedIds, onToggleExpand, onMobileCut, firstVisible,
}: {
  section: SectionDef; players: GflRosterPlayer[]; showFullRatings: boolean;
  newsIds: Set<string>; canEdit: boolean; tradeBlock: Set<string>;
  onToggleTradeBlock: (p: GflRosterPlayer) => void; cuts?: GflRosterCutsProps;
  expandedIds: Set<string>; onToggleExpand: (id: string) => void;
  onMobileCut: (p: GflRosterPlayer, trigger: HTMLButtonElement) => void; firstVisible: boolean;
}) {
  const [sort, setSort] = useState<SortState>(section.defaultSort);
  const columns = useMemo(
    () => section.columns().filter((c) => !c.extra || showFullRatings),
    [section, showFullRatings],
  );
  const toggleSort = useCallback((key: string, defaultDir: SortDir) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir }));
  }, []);
  const sorted = useMemo(() => {
    const arr = [...players];
    const col = columns.find((c) => c.key === sort.key);
    arr.sort((a, b) => {
      if (sort.key === 'defPos') {
        const ra = defPosRank(a.defensePos, a.position || a.pos);
        const rb = defPosRank(b.defensePos, b.position || b.pos);
        if (ra !== rb) return sort.dir === 'asc' ? ra - rb : rb - ra;
        return compareNullableNumbers(ratingSortValue(a.gflStats?.totalDefense ?? null), ratingSortValue(b.gflStats?.totalDefense ?? null), 'desc');
      }
      if (sort.key === 'name') {
        const c = displayName(a).localeCompare(displayName(b));
        return sort.dir === 'asc' ? c : -c;
      }
      if (sort.key === 'pos') {
        const c = posString(a).localeCompare(posString(b));
        return sort.dir === 'asc' ? c : -c;
      }
      if (sort.key === 'cutStatus' && cuts) {
        const ra = resolveEffectiveCutStatus(a, cuts.selections, { lockedIdentities: cuts.lockedIdentities });
        const rb = resolveEffectiveCutStatus(b, cuts.selections, { lockedIdentities: cuts.lockedIdentities });
        const va = ra ? CUT_STATUS_SORT_RANK[ra] : 3;
        const vb = rb ? CUT_STATUS_SORT_RANK[rb] : 3;
        if (va !== vb) return sort.dir === 'asc' ? va - vb : vb - va;
        return displayName(a).localeCompare(displayName(b));
      }
      if (col) return col.compare(a, b, sort.dir);
      return displayName(a).localeCompare(displayName(b));
    });
    return arr;
  }, [players, columns, sort, cuts]);
  const avgAge = computeAverageAge(players.map((p) => p.age));
  const thCls = 'px-1.5 sm:px-2 py-2 text-[9px] font-black uppercase tracking-wide text-slate-600 whitespace-nowrap bg-slate-50';
  const focusBtnCls = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded';
  const renderSortIcon = (key: string) =>
    sort.key === key ? (sort.dir === 'asc' ? <ChevronUp size={10} /> : <ChevronDown size={10} />) : <ArrowUpDown size={10} className="text-slate-400" />;
  const lockTitle = 'Injury pickup — locked at Release and must be returned to Free Agency when healed';
  return (
    <>
      <h3 className={`${firstVisible ? 'mt-2' : 'mt-6'} mb-2 px-1 text-[10px] font-black uppercase tracking-widest text-slate-600`}>
        {section.title} · {players.length}
        {avgAge !== null ? ` · AVG AGE ${avgAge}` : ''}
      </h3>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr>
              <th aria-sort={sort.key === 'name' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} scope="col"
                className={`${thCls} sticky left-0 z-20 text-left max-w-[165px] sm:max-w-none`}>
                <button type="button" aria-label="Sort by player" onClick={() => toggleSort('name', 'asc')}
                  className={`inline-flex items-center gap-0.5 hover:text-slate-900 ${focusBtnCls}`}>
                  Player {renderSortIcon('name')}
                </button>
              </th>
              <th aria-sort={(sort.key === 'pos' || sort.key === 'defPos') ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} scope="col"
                className={`${thCls} text-center`}>
                <button type="button" aria-label="Sort by position" onClick={() => toggleSort(section.groups.includes('DL') || section.groups.includes('LB') || section.groups.includes('DB') ? 'defPos' : 'pos', 'asc')}
                  className={`inline-flex items-center gap-0.5 hover:text-slate-900 ${focusBtnCls}`}>
                  Pos {renderSortIcon(section.groups.includes('DL') || section.groups.includes('LB') || section.groups.includes('DB') ? 'defPos' : 'pos')}
                </button>
              </th>
              {cuts && (
                <th aria-sort={sort.key === 'cutStatus' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} scope="col"
                  className={`${thCls} hidden lg:table-cell text-center`}>
                  <button type="button" aria-label="Sort by cut status" onClick={() => toggleSort('cutStatus', 'asc')}
                    className={`inline-flex items-center gap-0.5 hover:text-slate-900 ${focusBtnCls}`}>
                    Status {renderSortIcon('cutStatus')}
                  </button>
                </th>
              )}
              {columns.map((c) => (
                <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} scope="col"
                  className={`${thCls} ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
                  <button type="button" aria-label={`Sort by ${c.label}`} title={c.title ?? c.label} onClick={() => toggleSort(c.key, 'desc')}
                    className={`inline-flex items-center gap-0.5 hover:text-slate-900 ${focusBtnCls}`}>
                    {c.label} {renderSortIcon(c.key)}
                  </button>
                </th>
              ))}
              {canEdit && <th scope="col" className={`${thCls} text-center`}>TB</th>}
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => {
              const name = displayName(p);
              const key = p.identity || name;
              const expanded = expandedIds.has(key);
              const cutId = getCutPlayerIdentity(p);
              const cutStatus = cuts ? resolveEffectiveCutStatus(p, cuts.selections, { lockedIdentities: cuts.lockedIdentities }) : null;
              const cutLocked = cuts ? isPlayerCutLocked(p, cuts.lockedIdentities) : false;
              const isTradeBlocked = tradeBlock.has(key) || tradeBlock.has(p.identity || '');
              const hasHeadshot = Boolean(p.espnId && /^\d+$/.test(p.espnId));
              return (
                <React.Fragment key={key}>
                  <tr className="group border-t border-slate-100 hover:bg-slate-50/50">
                    <td className="px-2 py-2 sticky left-0 z-10 bg-white group-hover:bg-slate-50 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] max-w-[165px] sm:max-w-none">
                      <div className="flex items-center gap-2 min-w-0 max-w-[141px] sm:max-w-none overflow-hidden">
                        {hasHeadshot && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={`https://a.espncdn.com/i/headshots/nfl/players/full/${p.espnId}.png`} alt=""
                            loading="lazy"
                            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                            className="hidden sm:block w-7 h-7 rounded-full object-cover bg-slate-100 shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1 flex-nowrap min-w-0">
                            <button type="button" aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${name}`}
                              onClick={() => onToggleExpand(key)}
                              className={`inline-flex items-center gap-0.5 min-w-0 min-h-9 sm:min-h-0 py-0.5 text-left text-sm font-bold text-slate-900 hover:text-blue-700 ${focusBtnCls}`}>
                              {expanded ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
                              <span className="truncate">{name}</span>
                            </button>
                            {p.isIR && <span className="shrink-0 px-1 py-0.5 rounded text-[8px] font-black leading-none bg-red-100 text-red-700">IR</span>}
                            {cutLocked && <span title={lockTitle} className="shrink-0 inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[8px] font-black leading-none bg-teal-100 text-teal-800"><Lock size={8} /> INJ</span>}
                            {isTradeBlocked && !canEdit && <span className="shrink-0 px-1 py-0.5 rounded text-[8px] font-black leading-none bg-emerald-600 text-white">TB</span>}
                            <a href={`https://www.google.com/search?q=${encodeURIComponent(name)}`} target="_blank" rel="noopener noreferrer"
                              aria-label={`Google search for ${name}`} className={`shrink-0 p-1.5 -m-1.5 sm:p-0 sm:m-0 text-slate-600 hover:text-slate-900 ${focusBtnCls}`}><ExternalLink size={11} /></a>
                            {hasHeadshot && p.espnId && newsIds.has(p.espnId) && (
                              <a href={`https://www.espn.com/nfl/player/news/_/id/${p.espnId}`} target="_blank" rel="noopener noreferrer"
                                aria-label={`ESPN news for ${name}`} className={`shrink-0 p-1.5 -m-1.5 sm:p-0 sm:m-0 text-orange-600 hover:text-orange-700 transition-colors ${focusBtnCls}`}><Newspaper size={11} /></a>
                            )}
                          </div>
                          {p.nflTeam && <div className="text-[10px] text-slate-600 leading-tight truncate">{p.nflTeam}</div>}
                          {cuts && (
                            <button type="button" aria-label={`Edit cut status for ${name}`}
                              title={cutLocked ? lockTitle : undefined}
                              disabled={!cuts.canEdit || cutLocked}
                              onClick={(e) => { if (cuts.canEdit && !cutLocked) onMobileCut(p, e.currentTarget); }}
                              className={`lg:hidden mt-1 flex w-full items-center justify-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-black uppercase min-h-11 ${focusBtnCls} ${cutLocked
                                ? 'bg-teal-50 text-teal-800 border-teal-200 cursor-not-allowed'
                                : cutStatus === 'protected'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : cutStatus === 'pullback'
                                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                                    : 'bg-red-50 text-red-700 border-red-200'}`}>
                              {cutLocked ? <><Lock size={10} /> Locked</> : (cutStatus === 'protected' ? 'Protected' : cutStatus === 'pullback' ? 'Pullback' : 'Cut')}
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center"><PosBadge p={p} /></td>
                    {cuts && (
                      <td className="px-2 py-2 hidden lg:table-cell">
                        <CutStatusToggle compact status={cutStatus} canEdit={cuts.canEdit} playerName={name}
                          isInjuryLocked={cutLocked}
                          onSelect={(next) => cuts.onToggle(cutId, next)} />
                      </td>
                    )}
                    {columns.map((c) => {
                      const val = c.render(p);
                      return (
                        <td key={c.key} className={`px-1.5 sm:px-2 py-2 text-xs font-medium tabular-nums ${val === '—' ? 'text-slate-500' : 'text-slate-700'} whitespace-nowrap ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
                          {val}
                        </td>
                      );
                    })}
                    {canEdit && (
                      <td className="px-2 py-2 text-center">
                        <button type="button" aria-label={`Toggle trade block for ${name}`} aria-pressed={isTradeBlocked}
                          onClick={() => onToggleTradeBlock(p)}
                          className={`px-2 py-1 rounded text-[10px] font-black min-h-11 min-w-11 md:min-h-8 md:min-w-8 ${focusBtnCls} ${isTradeBlocked ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-slate-100 text-slate-600 hover:bg-emerald-600 hover:text-white'}`}>
                          TB
                        </button>
                      </td>
                    )}
                  </tr>
                  {expanded && (
                    <tr className="bg-slate-50/90 border-b border-slate-200"><td colSpan={columns.length + 2 + (cuts ? 1 : 0) + (canEdit ? 1 : 0)} className="p-0">
                      <ExpandedCard p={p} />
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function GflRosterTables(props: GflRosterTablesProps) {
  const { roster, searchTerm, newsIds, canEdit, tradeBlock, onToggleTradeBlock, cuts } = props;
  const [showFullRatings, setShowFullRatings] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [mobileCutTarget, setMobileCutTarget] = useState<GflRosterPlayer | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeMobileCut = useCallback(() => {
    setMobileCutTarget(null);
    const el = triggerRef.current;
    triggerRef.current = null;
    el?.focus();
  }, []);
  const openMobileCut = useCallback((p: GflRosterPlayer, trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    setMobileCutTarget(p);
  }, []);
  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!mobileCutTarget) return;
    const dialog = dialogRef.current;
    const getFocusable = () =>
      dialog
        ? Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'))
        : [];
    getFocusable()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMobileCut();
        return;
      }
      if (e.key === 'Tab') {
        const items = getFocusable();
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !dialog?.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialog?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileCutTarget, closeMobileCut]);
  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return roster.filter((p) => {
      if (q) {
        const fields = [p.name, p.pos, p.position, p.offensePos, p.defensePos, p.specialPos, p.nflTeam]
          .map((v) => String(v ?? '').toLowerCase());
        if (!fields.some((f) => f.includes(q))) return false;
      }
      if (cuts && cuts.statusFilter !== 'all') {
        if (resolveEffectiveCutStatus(p, cuts.selections, { lockedIdentities: cuts.lockedIdentities }) !== cuts.statusFilter) return false;
      }
      return true;
    });
  }, [roster, searchTerm, cuts]);
  const grouped = useMemo(() => SECTIONS.map((section) => ({
    section, players: filtered.filter((p) => section.groups.includes(gflPosGroup(p.offensePos, p.defensePos, p.specialPos, p.position || p.pos))),
  })).filter((g) => g.players.length > 0), [filtered]);
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h2 className="font-black uppercase tracking-tighter text-xl text-slate-900">GFL Stats</h2>
          <p className="text-xs text-slate-600">Click any player to expand full GFL card &amp; ratings</p>
        </div>
        <button type="button" aria-pressed={showFullRatings}
          onClick={() => setShowFullRatings((v) => !v)}
          className={`inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-4 py-2 rounded-xl border text-[10px] font-black uppercase tracking-widest focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${showFullRatings ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}`}>
          <SlidersHorizontal size={12} /> Show Full Ratings
        </button>
      </div>
      {roster.length === 0 ? <p className="text-sm text-slate-600">No players on roster.</p>
        : filtered.length === 0 ? <p className="text-sm text-slate-600">No players match current filters.</p>
        : grouped.map(({ section, players }, idx) => (
          <SectionTable key={section.title} section={section} players={players} showFullRatings={showFullRatings}
            newsIds={newsIds} canEdit={canEdit} tradeBlock={tradeBlock} onToggleTradeBlock={onToggleTradeBlock}
            cuts={cuts} expandedIds={expandedIds} onToggleExpand={toggleExpand}
            onMobileCut={openMobileCut} firstVisible={idx === 0} />
        ))}
      {typeof document !== 'undefined' && mobileCutTarget && cuts && cuts.canEdit && !isPlayerCutLocked(mobileCutTarget, cuts.lockedIdentities) && createPortal(
        <div className="fixed inset-0 z-[250] flex items-end sm:items-center justify-center bg-slate-900/50 p-4" onClick={closeMobileCut}>
          <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={`Cut status for ${displayName(mobileCutTarget)}`}
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-black text-slate-900">{displayName(mobileCutTarget)}</h3>
              <button type="button" aria-label="Close cut picker" onClick={closeMobileCut}
                className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl hover:bg-slate-100 text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><X size={18} /></button>
            </div>
            <div className="flex flex-col gap-2">
              {([
                { value: 'protected', label: 'Protect', activeCls: 'bg-emerald-600 text-white border-emerald-600' },
                { value: 'pullback', label: 'Pullback', activeCls: 'bg-blue-600 text-white border-blue-600' },
                { value: 'cut', label: 'Cut', activeCls: 'bg-red-600 text-white border-red-600' },
              ] as const).map(({ value, label, activeCls }) => (
                <button key={value} type="button" aria-label={`${label} ${displayName(mobileCutTarget)}`} aria-pressed={(resolveEffectiveCutStatus(mobileCutTarget, cuts.selections, { lockedIdentities: cuts.lockedIdentities }) ?? 'cut') === value}
                  onClick={() => { cuts.onToggle(getCutPlayerIdentity(mobileCutTarget), value); closeMobileCut(); }}
                  className={`w-full min-h-11 py-3 rounded-xl border font-black uppercase text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${(resolveEffectiveCutStatus(mobileCutTarget, cuts.selections, { lockedIdentities: cuts.lockedIdentities }) ?? 'cut') === value ? activeCls : 'border-slate-200 bg-slate-100 text-slate-700'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>, document.body)}
    </div>
  );
}



