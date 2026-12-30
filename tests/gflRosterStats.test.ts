import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAverageAge,
  computeAvgBlock,
  compareAvgBlock,
  compareNullableNumbers,
  defPosRank,
  formatRating,
  formatRatio,
  formatSalary,
  gflPosGroup,
  normalizeGflStats,
  parseRating,
  parseSalaryNumber,
  parseStatNumber,
  ratingSortValue,
} from '../lib/gflRosterStats';

test('parseStatNumber handles numbers, strings, and placeholders', () => {
  assert.equal(parseStatNumber(0), 0);
  assert.equal(parseStatNumber(''), null);
  assert.equal(parseStatNumber(null), null);
  assert.equal(parseStatNumber(undefined), null);
  assert.equal(parseStatNumber('—'), null);
  assert.equal(parseStatNumber('250'), 250);
  assert.equal(parseStatNumber('-5'), -5);
  assert.equal(parseStatNumber('abc'), null);
  assert.equal(parseStatNumber('-'), null);
  assert.equal(parseStatNumber('N/A'), null);
  assert.equal(parseStatNumber('n/a'), null);
  assert.equal(parseStatNumber(true), null);
  assert.equal(parseStatNumber(250), 250);
  assert.equal(parseStatNumber('  42  '), 42);
  assert.equal(parseStatNumber('0'), 0);
});

test('parseRating handles 10+, overflow, numbers, and placeholders', () => {
  assert.equal(parseRating('10+'), '10+');
  assert.equal(parseRating('11'), '10+');
  assert.equal(parseRating(12), '10+');
  assert.equal(parseRating('8'), 8);
  assert.equal(parseRating(0), 0);
  assert.equal(parseRating(''), null);
  assert.equal(parseRating(null), null);
  assert.equal(parseRating('N/A'), null);
  assert.equal(parseRating(undefined), null);
  assert.equal(parseRating('n/a'), null);
  assert.equal(parseRating('—'), null);
  assert.equal(parseRating(10), 10);
  assert.equal(parseRating('10'), 10);
  assert.equal(parseRating('abc'), null);
});

test('ratingSortValue and formatRating', () => {
  assert.equal(ratingSortValue('10+'), 11);
  assert.equal(ratingSortValue(8), 8);
  assert.equal(ratingSortValue(0), 0);
  assert.equal(ratingSortValue(null), null);

  assert.equal(formatRating(null), '—');
  assert.equal(formatRating('10+'), '10+');
  assert.equal(formatRating(8), '8');
  assert.equal(formatRating(0), '0');
});

test('compareNullableNumbers sorts nulls last in both directions', () => {
  assert.equal(compareNullableNumbers(null, null, 'asc'), 0);
  assert.equal(compareNullableNumbers(null, null, 'desc'), 0);
  assert.equal(compareNullableNumbers(null, 5, 'asc'), 1);
  assert.equal(compareNullableNumbers(null, 5, 'desc'), 1);
  assert.equal(compareNullableNumbers(5, null, 'asc'), -1);
  assert.equal(compareNullableNumbers(5, null, 'desc'), -1);
  assert.equal(compareNullableNumbers(0, null, 'asc'), -1);
  assert.equal(compareNullableNumbers(null, 0, 'desc'), 1);

  assert.equal(compareNullableNumbers(1, 2, 'asc'), -1);
  assert.equal(compareNullableNumbers(2, 1, 'asc'), 1);
  assert.equal(compareNullableNumbers(1, 2, 'desc'), 1);
  assert.equal(compareNullableNumbers(2, 1, 'desc'), -1);
  assert.equal(compareNullableNumbers(0, -5, 'asc'), 5);
  assert.equal(compareNullableNumbers(-5, 0, 'desc'), 5);
  assert.equal(compareNullableNumbers(9, 100, 'asc'), -91);
  assert.equal(compareNullableNumbers(9, 100, 'desc'), 91);
});

test('computeAvgBlock handles both 10+, one 10+, numeric, and null', () => {
  assert.deepEqual(computeAvgBlock('10+', '10+'), {
    value: 11,
    isPlus: true,
    display: '10+',
  });
  assert.deepEqual(computeAvgBlock('10+', 8), {
    value: 9.5,
    isPlus: true,
    display: '9.5+',
  });
  assert.deepEqual(computeAvgBlock(8, '10+'), {
    value: 9.5,
    isPlus: true,
    display: '9.5+',
  });
  assert.deepEqual(computeAvgBlock(8, 9), {
    value: 8.5,
    isPlus: false,
    display: '8.5',
  });
  assert.equal(computeAvgBlock(null, 8), null);
  assert.equal(computeAvgBlock(8, null), null);
  assert.equal(computeAvgBlock(null, null), null);
});

test('compareAvgBlock sorts nulls last and prefers isPlus on equal value', () => {
  const plus: { value: number; isPlus: boolean; display: string } = {
    value: 9.5,
    isPlus: true,
    display: '9.5+',
  };
  const plain: { value: number; isPlus: boolean; display: string } = {
    value: 9.5,
    isPlus: false,
    display: '9.5',
  };

  assert.equal(compareAvgBlock(null, null, 'asc'), 0);
  assert.equal(compareAvgBlock(null, null, 'desc'), 0);
  assert.equal(compareAvgBlock(null, plus, 'asc'), 1);
  assert.equal(compareAvgBlock(null, plus, 'desc'), 1);
  assert.equal(compareAvgBlock(plus, null, 'asc'), -1);
  assert.equal(compareAvgBlock(plus, null, 'desc'), -1);

  assert.equal(compareAvgBlock(plus, plain, 'asc'), -1);
  assert.equal(compareAvgBlock(plus, plain, 'desc'), -1);
  assert.equal(compareAvgBlock(plain, plus, 'asc'), 1);
  assert.equal(compareAvgBlock(plain, plus, 'desc'), 1);
  assert.equal(compareAvgBlock(plus, plus, 'asc'), 0);

  const low = { value: 8, isPlus: false, display: '8.0' };
  const high = { value: 9, isPlus: false, display: '9.0' };
  assert.equal(compareAvgBlock(low, high, 'asc'), -1);
  assert.equal(compareAvgBlock(low, high, 'desc'), 1);
  assert.equal(compareAvgBlock(high, low, 'asc'), 1);
  assert.equal(compareAvgBlock(high, low, 'desc'), -1);
});

test('formatRatio handles zero denominator, nulls, ratios, and percentages', () => {
  assert.deepEqual(formatRatio(10, 0), { value: null, display: '—' });
  assert.deepEqual(formatRatio(null, 10), { value: null, display: '—' });
  assert.deepEqual(formatRatio(10, null), { value: null, display: '—' });
  assert.deepEqual(formatRatio(null, null), { value: null, display: '—' });

  const ratio = formatRatio(1, 4);
  assert.equal(ratio.value, 0.25);
  assert.equal(ratio.display, '0.3');

  const pct = formatRatio(1, 4, true);
  assert.equal(pct.value, 25);
  assert.equal(pct.display, '25.0%');

  const pctZero = formatRatio(0, 10, true);
  assert.equal(pctZero.value, 0);
  assert.equal(pctZero.display, '0.0%');
});

test('normalizeGflStats maps keys case-insensitively and handles missing/zero/10+', () => {
  const stats = normalizeGflStats({
    'pass TD': '3',
    'pass td': '3',
    'PUNT INSIDE 20': '5',
    'punt inside 20': '5',
    Games: '16',
    'Pass Yards': '250',
    'pass yards': '250',
    'rush yards': '0',
    'run block': '10+',
    'pass block': '8',
    Salary: '$100,000',
    Durability: '90',
    'Sacks Taken': '5',
  });

  assert.equal(stats.games, 16);
  assert.equal(stats.passTd, 3);
  assert.equal(stats.passYards, 250);
  assert.equal(stats.rushYards, 0);
  assert.equal(stats.puntInside20, 5);
  assert.equal(stats.runBlock, '10+');
  assert.equal(stats.passBlock, 8);
  assert.equal(stats.completions, null);
  assert.equal(stats.receiving, null);
  assert.equal(stats.shortYardage, null);

  // Salary / durability / QB sacks taken must not leak into GflStats.
  assert.equal('salary' in stats, false);
  assert.equal('durability' in stats, false);
  assert.equal('sacksTaken' in stats, false);

  const empty = normalizeGflStats(null);
  assert.equal(empty.games, null);
  assert.equal(empty.runBlock, null);
  assert.equal(empty.totalDefense, null);

  const undefinedStats = normalizeGflStats(undefined);
  assert.equal(undefinedStats.games, null);
  assert.equal(undefinedStats.puntInside20, null);

  const zeroAndPlus = normalizeGflStats({
    'pass TD': '0',
    'receiving': '11',
    'total defense': '10+',
    'short yardage': '—',
  });
  assert.equal(zeroAndPlus.passTd, 0);
  assert.equal(zeroAndPlus.receiving, '10+');
  assert.equal(zeroAndPlus.totalDefense, '10+');
  assert.equal(zeroAndPlus.shortYardage, null);

  const extra = normalizeGflStats({
    breakaway: '8',
    audible: '7',
    pressure: '9',
    uniform: '12',
    years: '5',
  });
  assert.equal(extra.breakaway, 8);
  assert.equal(extra.audible, 7);
  assert.equal(extra.pressure, 9);
  assert.equal(extra.uniform, '12');
  assert.equal(extra.years, 5);

  assert.equal(normalizeGflStats({ uniform: '' }).uniform, null);
  assert.equal(normalizeGflStats({ uniform: '—' }).uniform, null);
  assert.equal(normalizeGflStats({ uniform: 'N/A' }).uniform, null);
  assert.equal(normalizeGflStats({ uniform: 'n/a' }).uniform, null);
  assert.equal(normalizeGflStats({}).uniform, null);
  assert.equal(normalizeGflStats({ breakaway: '—', audible: 'N/A', pressure: '', years: '' }).breakaway, null);
  assert.equal(normalizeGflStats({ breakaway: '—', audible: 'N/A', pressure: '', years: '' }).audible, null);
  assert.equal(normalizeGflStats({ breakaway: '—', audible: 'N/A', pressure: '', years: '' }).pressure, null);
  assert.equal(normalizeGflStats({ breakaway: '—', audible: 'N/A', pressure: '', years: '' }).years, null);
});

test('gflPosGroup maps positions in priority order', () => {
  assert.equal(gflPosGroup(null, null, null, 'SAF'), 'DB');
  assert.equal(gflPosGroup(null, null, null, 'OC'), 'OL');
  assert.equal(gflPosGroup(null, 'DE-LB', null, null), 'DL');
  assert.equal(gflPosGroup('WR', 'CB', null, null), 'WR');
  assert.equal(gflPosGroup(null, null, 'WR/KR', null), 'WR');
  assert.equal(gflPosGroup(null, null, 'KR', null), 'OTHER');
  assert.equal(gflPosGroup(null, null, null, null), 'OTHER');
  assert.equal(gflPosGroup('', '', '', ''), 'OTHER');
  assert.equal(gflPosGroup('QB', null, null, null), 'QB');
  assert.equal(gflPosGroup('HB', null, null, null), 'RB');
  assert.equal(gflPosGroup(null, null, 'K', null), 'K');
  assert.equal(gflPosGroup(null, null, 'P', null), 'P');
  assert.equal(gflPosGroup(null, null, null, 'lower'), 'OTHER');
});

test('defPosRank ranks defensive positions', () => {
  assert.equal(defPosRank('DE-LB', null), 0);
  assert.equal(defPosRank('ILB', null), 1);
  assert.equal(defPosRank('SAF', null), 2);
  assert.equal(defPosRank('QB', null), 3);
  assert.equal(defPosRank(null, 'DE'), 0);
  assert.equal(defPosRank(null, 'MLB'), 1);
  assert.equal(defPosRank(null, 'CB'), 2);
  assert.equal(defPosRank(null, null), 3);
  assert.equal(defPosRank('', ''), 3);
});

test('parseSalaryNumber and formatSalary', () => {
  assert.equal(parseSalaryNumber('$100,000'), 100000);
  assert.equal(parseSalaryNumber('100000'), 100000);
  assert.equal(parseSalaryNumber(25000), 25000);
  assert.equal(parseSalaryNumber('$1,250'), 1250);
  assert.equal(parseSalaryNumber(null), null);
  assert.equal(parseSalaryNumber(undefined), null);
  assert.equal(parseSalaryNumber(''), null);
  assert.equal(parseSalaryNumber('N/A'), null);
  assert.equal(parseSalaryNumber('n/a'), null);
  assert.equal(parseSalaryNumber('—'), null);
  assert.equal(parseSalaryNumber('abc'), null);
  assert.equal(parseSalaryNumber('0'), 0);

  assert.equal(formatSalary('$100,000'), '$100000');
  assert.equal(formatSalary(25000), '$25000');
  assert.equal(formatSalary('500'), '$500');
  assert.equal(formatSalary(null), '—');
  assert.equal(formatSalary(undefined), '—');
  assert.equal(formatSalary(''), '—');
  assert.equal(formatSalary('N/A'), '—');
  assert.equal(formatSalary(0), '—');
  assert.equal(formatSalary('0'), '—');
  assert.equal(formatSalary(-5), '—');
  assert.equal(formatSalary('$0'), '—');
});

test('computeAverageAge ignores invalid values', () => {
  assert.equal(computeAverageAge([25, 27, 29]), '27.0');
  assert.equal(computeAverageAge(['25', '27']), '26.0');
  assert.equal(computeAverageAge([null, undefined, '', 0, -1, NaN, 30]), '30.0');
  assert.equal(computeAverageAge([]), null);
  assert.equal(computeAverageAge([null, undefined, '']), null);
  assert.equal(computeAverageAge([0, -5, NaN]), null);
  assert.equal(computeAverageAge(['abc', 25]), '25.0');
});
