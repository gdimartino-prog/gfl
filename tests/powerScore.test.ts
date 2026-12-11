import test from 'node:test';
import assert from 'node:assert/strict';
import { posGroup, powerScore } from '../lib/power-score';

test('posGroup maps all standard single positions', () => {
  const cases: Array<[string, string]> = [
    ['QB', 'QB'],
    ['RB', 'RB'],
    ['HB', 'RB'],
    ['FB', 'RB'],
    ['WR', 'WR'],
    ['TE', 'TE'],
    ['OL', 'OL'],
    ['OT', 'OL'],
    ['OG', 'OL'],
    ['C', 'OL'],
    ['G', 'OL'],
    ['T', 'OL'],
    ['DL', 'DL'],
    ['DE', 'DL'],
    ['DT', 'DL'],
    ['NT', 'DL'],
    ['LB', 'LB'],
    ['ILB', 'LB'],
    ['OLB', 'LB'],
    ['MLB', 'LB'],
    ['DB', 'DB'],
    ['CB', 'DB'],
    ['S', 'DB'],
    ['SS', 'DB'],
    ['FS', 'DB'],
    ['K', 'K'],
    ['P', 'P'],
  ];

  for (const [raw, expected] of cases) {
    assert.equal(posGroup(null, null, null, raw), expected, `position ${raw}`);
  }
});

test('posGroup splits hyphenated and slashed hybrid positions to primary group', () => {
  assert.equal(posGroup(null, 'LB-S', null, 'LB-S'), 'LB');
  assert.equal(posGroup(null, 'DE-LB', null, 'DE-LB'), 'DL');
  assert.equal(posGroup('G-T', null, null, 'G-T'), 'OL');
  assert.equal(posGroup('C-G', null, null, 'C-G'), 'OL');
  assert.equal(posGroup('C-T', null, null, 'C-T'), 'OL');
  assert.equal(posGroup('RB-WR', null, 'KR', 'RB-WR/KR'), 'RB');
  assert.equal(posGroup('QB-RB', null, null, 'QB-RB'), 'QB');
  assert.equal(posGroup(null, null, 'K-P', 'K-P'), 'K');
  assert.equal(posGroup(null, 'CB', 'KR', 'CB/KR'), 'DB');
  assert.equal(posGroup('WR', 'CB', null, 'WR/CB'), 'WR');
  assert.equal(posGroup('HB', 'DL', null, 'HB/DL'), 'RB');
  assert.equal(posGroup(null, 'S', 'PR', 'S/PR'), 'DB');
  // Falls back from non-group special designation to position when needed
  assert.equal(posGroup(null, null, 'KR', 'WR/KR'), 'WR');
});

test('posGroup returns OTHER for empty or non-group values', () => {
  assert.equal(posGroup(null, null, null, null), 'OTHER');
  assert.equal(posGroup('', '', '', ''), 'OTHER');
  assert.equal(posGroup(null, null, 'KR', 'KR'), 'OTHER');
});

test('powerScore computes non-zero scores for hybrid-position players', () => {
  // LB-S (e.g. Josh Metellus)
  assert.equal(
    powerScore(null, 'LB-S', null, 'LB-S', {
      totalTackles: 80,
      sacks: 2,
      interceptions: 3,
      passesDefended: 7,
    }),
    62,
  );
  // DE-LB
  assert.equal(
    powerScore(null, 'DE-LB', null, 'DE-LB', { totalTackles: 40, sacks: 10 }),
    50,
  );
  // G-T
  assert.equal(powerScore('G-T', null, null, 'G-T', { gamesPlayed: 14 }), 14);
  // K-P
  assert.equal(
    powerScore(null, null, 'K-P', 'K-P', { fieldGoalsMade: 20, extraPointsMade: 35 }),
    95,
  );
  // RB-WR
  assert.equal(
    powerScore('RB-WR', null, 'KR', 'RB-WR/KR', {
      rushingYards: 200,
      receivingYards: 600,
      receivingTouchdowns: 4,
    }),
    104,
  );
});
