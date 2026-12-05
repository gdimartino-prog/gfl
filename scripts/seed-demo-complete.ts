/**
 * Idempotent full seed & sanitation script for the Demo league (leagueId = 2, AFL).
 * Strictly reads from leagueId = 1 (GFL) and writes ONLY to leagueId = 2 (Demo)
 * and Vercel Blob keys prefixed with `2/`.
 *
 * RUN:
 *   node --env-file=.env.local --import tsx scripts/seed-demo-complete.ts
 *   node --env-file=.env.local --import tsx scripts/seed-demo-complete.ts --enable-live-demo-clocks
 *
 * NOTE: Keep `--enable-live-demo-clocks` OFF until the Demo cron & notify
 * safety guards in `lib/notify.ts`, `app/api/cron/draft/route.ts`, and
 * `app/api/cron/cuts-alert/route.ts` are deployed to Vercel production.
 */

import { db } from '../lib/db';
import {
  teams,
  players,
  transactions,
  draftPicks,
  pickTransfers,
  cuts,
  rules,
  resources,
  standings,
  schedule,
  tradeBlock,
  draftAutoPickQueue,
  polls,
  pollOptions,
  pollVotes,
} from '../schema';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { put } from '@vercel/blob';

const GFL = 1;
const DEMO = 2;
const TOUCH_ID = 'seed-demo';
const PHOTOS_BLOB_URL = 'https://vlywku3xqdrolqhy.public.blob.vercel-storage.com/Player-Photos-2026.zip';
const ENABLE_LIVE_DEMO_CLOCKS = process.argv.includes('--enable-live-demo-clocks');

function formatCoaFilename(teamName: string): string {
  return teamName.replace(/[/\\]/g, '').replace(/\s+/g, '_').toUpperCase() + '.COA';
}

function buildSampleCoaContent(teamName: string, nickname: string | null, coach: string | null): string {
  const display = `${teamName} ${nickname ?? ''}`.trim();
  return [
    `ACTION! PC FOOTBALL COACH FILE (DEMO)`,
    `TEAM=${display}`,
    `COACH=${coach ?? 'Demo Coach'}`,
    `SEASON=2026`,
    `OFFENSE=PRO_SET`,
    `DEFENSE=4-3_BASE`,
    `AGGRESSION=BALANCED`,
    `NOTE=Sample COA exported for ${display} in AFL Demo League`,
    ``,
  ].join('\n');
}

const SAMPLE_BOX_SCORE = `Action! PC Football - Game Box Score (Sample)
2026 Season - Week 12
Vico Vipers (VV) at Amalfi Coast (AFL)

Score by Quarters     1    2    3    4   Total
-------------------  --   --   --   --   -----
Vico Vipers           7   10    7    3     27
Amalfi Coast          3   14    0    7     24

Scoring Summary:
1st Qtr:
  VV  - J. Mixon 4 yd run (kick good) - 07:42 (VV 7, AFL 0)
  AFL - B. Aubrey 46 yd FG - 02:15 (VV 7, AFL 3)
2nd Qtr:
  AFL - C. Lamb 28 yd pass from J. Burrow (kick good) - 11:04 (AFL 10, VV 7)
  VV  - M. Nabers 19 yd pass from B. Purdy (kick good) - 05:38 (VV 14, AFL 10)
  AFL - D. Samuel 12 yd pass from J. Burrow (kick good) - 01:12 (AFL 17, VV 14)
  VV  - K. Fairbairn 51 yd FG - 00:03 (VV 17, AFL 17)
3rd Qtr:
  VV  - B. Purdy 6 yd run (kick good) - 06:19 (VV 24, AFL 17)
4th Qtr:
  AFL - K. Williams 2 yd run (kick good) - 09:45 (VV 24, AFL 24)
  VV  - K. Fairbairn 38 yd FG - 00:08 (VV 27, AFL 24)

Team Stats                  VV        AFL
First Downs                 22         20
Total Net Yards            389        362
Rushing Yards              124         98
Passing Yards              265        264
Turnovers                    1          2
Time of Possession       31:40      28:20

Passing:
  VV  - B. Purdy: 23-34, 272 yds, 1 TD, 1 INT
  AFL - J. Burrow: 22-35, 276 yds, 2 TD, 1 INT

Rushing:
  VV  - J. Mixon: 21 att, 96 yds, 1 TD
  AFL - K. Williams: 18 att, 82 yds, 1 TD

Receiving:
  VV  - M. Nabers: 8 rec, 114 yds, 1 TD
  AFL - C. Lamb: 9 rec, 128 yds, 1 TD; D. Samuel: 5 rec, 68 yds, 1 TD

Defense:
  VV  - Z. Franklin: 11 tkl, 1.0 sack, 1 FF
  AFL - M. Parsons: 7 tkl, 2.0 sacks
`;

async function main() {
  console.log('=== Starting Demo League (leagueId=2) Seed & Sanitation ===');

  // ── 1. Sanitize Demo teams (preserve IDs, passwords, isCommissioner) ───────
  await db
    .update(teams)
    .set({
      name: 'Pyongyang',
      coach: 'Eddie Grant',
      email: 'pyongyang@demo.com',
      mobile: null,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    })
    .where(and(eq(teams.leagueId, DEMO), sql`upper(${teams.teamshort}) = 'PT'`));

  await db
    .update(teams)
    .set({
      email: 'vico@demo.com',
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    })
    .where(and(eq(teams.leagueId, DEMO), sql`upper(${teams.teamshort}) = 'VV'`));

  console.log('1. Sanitized PT & VV team rows in Demo.');

  // ── 2. Load teams & build GFL -> Demo mappings ─────────────────────────────
  const gflTeams = await db.select().from(teams).where(eq(teams.leagueId, GFL));
  const demoTeams = await db.select().from(teams).where(eq(teams.leagueId, DEMO));

  const demoByShort = new Map(
    demoTeams.filter(t => t.teamshort).map(t => [t.teamshort!.toUpperCase(), t]),
  );
  const demoById = new Map(demoTeams.map(t => [t.id, t]));
  const gflById = new Map(gflTeams.map(t => [t.id, t]));

  // Primary mapping (for players, draft picks, pick transfers, cuts)
  // 17 matching active shortcodes + JJ -> LM
  const teamMap = new Map<number, number>();
  for (const gt of gflTeams) {
    const ts = gt.teamshort?.toUpperCase();
    if (!ts) continue;
    const match = demoByShort.get(ts);
    if (match) {
      teamMap.set(gt.id, match.id);
    } else if (ts === 'JJ') {
      const lm = demoByShort.get('LM');
      if (lm) teamMap.set(gt.id, lm.id);
    }
  }

  // Historical mapping (for 2023–2025 schedule & standings where TFT/HA played instead of PT/LES)
  const histTeamMap = new Map<number, number>(teamMap);
  const ptDemo = demoByShort.get('PT');
  const lesDemo = demoByShort.get('LES');
  for (const gt of gflTeams) {
    const ts = gt.teamshort?.toUpperCase();
    if (ts === 'TFT' && ptDemo) histTeamMap.set(gt.id, ptDemo.id);
    if (ts === 'HA' && lesDemo) histTeamMap.set(gt.id, lesDemo.id);
  }

  // GFL team name -> Demo team name (for transactions scrubbing)
  const gflTeamNameToDemoName = new Map<string, string>();
  for (const gt of gflTeams) {
    const demoId = histTeamMap.get(gt.id);
    const demoTeam = demoId ? demoById.get(demoId) : undefined;
    if (demoTeam) {
      gflTeamNameToDemoName.set(gt.name.trim().toLowerCase(), demoTeam.name);
    }
  }
  const lmTeam = demoByShort.get('LM');
  const ctTeam = demoByShort.get('CT');
  if (lmTeam) {
    gflTeamNameToDemoName.set('jefferson', lmTeam.name);
    gflTeamNameToDemoName.set('justin', lmTeam.name);
  }
  if (ptDemo) {
    gflTeamNameToDemoName.set('tinton falls', ptDemo.name);
    gflTeamNameToDemoName.set('pyongyang', ptDemo.name);
  }
  if (ctTeam) {
    gflTeamNameToDemoName.set('gotham city', ctTeam.name);
  }

  // GFL coach name -> Demo coach name
  const gflCoachToDemoCoach = new Map<string, string>();
  for (const gt of gflTeams) {
    if (!gt.coach) continue;
    const demoId = histTeamMap.get(gt.id);
    const demoTeam = demoId ? demoById.get(demoId) : undefined;
    if (demoTeam?.coach) {
      gflCoachToDemoCoach.set(gt.coach.trim().toLowerCase(), demoTeam.coach);
    }
  }
  const demoTeamByName = new Map(demoTeams.map(t => [t.name.trim().toLowerCase(), t]));

  console.log(`2. Mapped ${teamMap.size} primary GFL teams and ${histTeamMap.size} historical teams to ${demoTeams.length} Demo teams.`);

  // ── 3. Clear Demo child tables in FK-safe order before replacing players ──
  await db.delete(draftAutoPickQueue).where(eq(draftAutoPickQueue.leagueId, DEMO));
  await db.delete(draftPicks).where(eq(draftPicks.leagueId, DEMO));
  await db.delete(pickTransfers).where(eq(pickTransfers.leagueId, DEMO));
  await db.delete(tradeBlock).where(eq(tradeBlock.leagueId, DEMO));
  await db.delete(cuts).where(eq(cuts.leagueId, DEMO));
  await db.delete(polls).where(eq(polls.leagueId, DEMO));
  await db.delete(schedule).where(eq(schedule.leagueId, DEMO));
  await db.delete(standings).where(eq(standings.leagueId, DEMO));
  await db.delete(transactions).where(eq(transactions.leagueId, DEMO));
  await db.delete(resources).where(eq(resources.leagueId, DEMO));
  await db.delete(players).where(eq(players.leagueId, DEMO));
  console.log('3. Cleared stale Demo league data (leagueId=2 only).');

  // ── 4. Clone GFL 2026 players into Demo ────────────────────────────────────
  const gflPlayers = await db.select().from(players).where(eq(players.leagueId, GFL));
  const insertedDemoPlayers: { id: number; identity: string | null; name: string }[] = [];
  const BATCH = 200;

  for (let i = 0; i < gflPlayers.length; i += BATCH) {
    const chunk = gflPlayers.slice(i, i + BATCH).map(({ id: _id, leagueId: _l, teamId, touch_dt: _td, touch_id: _ti, ...rest }) => ({
      ...rest,
      leagueId: DEMO,
      teamId: teamId ? (teamMap.get(teamId) ?? null) : null,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    }));
    const ret = await db.insert(players).values(chunk).returning({
      id: players.id,
      identity: players.identity,
      name: players.name,
    });
    insertedDemoPlayers.push(...ret);
  }

  const demoPlayerByIdentity = new Map<string, number>();
  const demoPlayerByName = new Map<string, number>();
  for (const dp of insertedDemoPlayers) {
    if (dp.identity) demoPlayerByIdentity.set(dp.identity.toLowerCase(), dp.id);
    demoPlayerByName.set(dp.name.toLowerCase(), dp.id);
  }
  const gflPlayerToDemoPlayer = new Map<number, number>();
  for (const gp of gflPlayers) {
    const matchId =
      (gp.identity ? demoPlayerByIdentity.get(gp.identity.toLowerCase()) : undefined) ??
      demoPlayerByName.get(gp.name.toLowerCase());
    if (matchId) gflPlayerToDemoPlayer.set(gp.id, matchId);
  }
  console.log(`4. Cloned ${insertedDemoPlayers.length} players into Demo (mapped ${gflPlayerToDemoPlayer.size} IDs).`);

  // ── 5. Rebuild Demo schedule (2023–2026) with Demo team IDs ───────────────
  const gflSched = await db
    .select()
    .from(schedule)
    .where(and(eq(schedule.leagueId, GFL), gte(schedule.year, 2023)));

  const demoSchedRows = [];
  let schedSkipped = 0;
  for (const { id: _id, leagueId: _l, homeTeamId, awayTeamId, touch_dt: _td, touch_id: _ti, ...rest } of gflSched) {
    const h = histTeamMap.get(homeTeamId);
    const a = histTeamMap.get(awayTeamId);
    if (!h || !a || h === a) {
      schedSkipped++;
      continue;
    }
    demoSchedRows.push({
      ...rest,
      leagueId: DEMO,
      homeTeamId: h,
      awayTeamId: a,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    });
  }
  for (let i = 0; i < demoSchedRows.length; i += BATCH) {
    await db.insert(schedule).values(demoSchedRows.slice(i, i + BATCH));
  }
  console.log(`5. Inserted ${demoSchedRows.length} Demo schedule games (2023–2026, skipped ${schedSkipped} extra historical rows).`);

  // ── 6. Rebuild Demo standings (2023–2026) with Demo IDs, coaches & pts ─────
  const gflStandings = await db
    .select()
    .from(standings)
    .where(and(eq(standings.leagueId, GFL), gte(standings.year, 2023)));

  const seenStandingKey = new Set<string>();
  const demoStandingRows = [];
  for (const { id: _id, leagueId: _l, teamId, coachName: _cn, oldTeamName: _ot, touch_dt: _td, touch_id: _ti, ...rest } of gflStandings) {
    const demoTid = histTeamMap.get(teamId);
    if (!demoTid) continue;
    const key = `${rest.year}-${demoTid}`;
    if (seenStandingKey.has(key)) continue;
    seenStandingKey.add(key);

    const demoTeam = demoById.get(demoTid);
    demoStandingRows.push({
      ...rest,
      leagueId: DEMO,
      teamId: demoTid,
      coachName: demoTeam?.coach ?? null,
      oldTeamName: null,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    });
  }
  for (let i = 0; i < demoStandingRows.length; i += BATCH) {
    await db.insert(standings).values(demoStandingRows.slice(i, i + BATCH));
  }
  console.log(`6. Inserted ${demoStandingRows.length} Demo standings rows (2023–2026).`);

  // ── 7. Rebuild Demo draft_picks (2026 mid-draft active + 2027–2028) & transfers
  const gflPicks = await db.select().from(draftPicks).where(eq(draftPicks.leagueId, GFL));
  // Anchor R1–R5 picks at 45-min intervals ending 2h ago on pick #90 so zero
  // R1–R5 picks are late and pick #91's 12h clock has ~10h remaining.
  const draftStartMs = Date.now() - (90 * 45 + 120) * 60 * 1000;
  const draftStartIso = new Date(draftStartMs).toISOString();

  // Find highest pick number in 2026 round 5
  const r5Picks = gflPicks.filter(p => p.year === 2026 && p.round === 5);
  const lastR5PickNum = r5Picks.length > 0 ? Math.max(...r5Picks.map(p => p.pick)) : -1;

  const demoPickRows = [];
  for (const p of gflPicks) {
    const origDemo = p.originalTeamId ? teamMap.get(p.originalTeamId) ?? null : null;
    const currDemo = p.currentTeamId ? teamMap.get(p.currentTeamId) ?? null : null;
    if (!origDemo || !currDemo) continue;

    if (p.year === 2026 && p.round <= 5) {
      const mappedPlayerId =
        (p.playerId ? gflPlayerToDemoPlayer.get(p.playerId) : undefined) ??
        (p.selectedPlayerName ? demoPlayerByName.get(p.selectedPlayerName.toLowerCase()) : undefined) ??
        null;
      demoPickRows.push({
        leagueId: DEMO,
        year: p.year,
        round: p.round,
        pick: p.pick,
        draftType: p.draftType,
        originalTeamId: origDemo,
        currentTeamId: currDemo,
        playerId: mappedPlayerId,
        scheduledAt: null,
        pickedAt: new Date(draftStartMs + p.pick * 45 * 60 * 1000),
        passed: false,
        warningSent: false,
        selectedPlayerName: p.selectedPlayerName,
        touch_id: TOUCH_ID,
        touch_dt: new Date(),
      });
    } else {
      demoPickRows.push({
        leagueId: DEMO,
        year: p.year,
        round: p.round,
        pick: p.pick,
        draftType: p.draftType,
        originalTeamId: origDemo,
        currentTeamId: currDemo,
        playerId: null,
        scheduledAt: null,
        pickedAt: null,
        passed: false,
        warningSent: false,
        selectedPlayerName: null,
        touch_id: TOUCH_ID,
        touch_dt: new Date(),
      });
    }
  }
  for (let i = 0; i < demoPickRows.length; i += BATCH) {
    await db.insert(draftPicks).values(demoPickRows.slice(i, i + BATCH));
  }

  const gflTransfers = await db.select().from(pickTransfers).where(eq(pickTransfers.leagueId, GFL));
  const demoTransferRows = [];
  for (const pt of gflTransfers) {
    const origDemo = pt.originalTeamId ? teamMap.get(pt.originalTeamId) ?? null : null;
    const currDemo = pt.currentTeamId ? teamMap.get(pt.currentTeamId) ?? null : null;
    if (!origDemo || !currDemo) continue;
    const mappedHistory = (pt.history ?? [])
      .map(id => teamMap.get(id))
      .filter((id): id is number => typeof id === 'number');
    demoTransferRows.push({
      leagueId: DEMO,
      year: pt.year,
      draftType: pt.draftType,
      round: pt.round,
      originalTeamId: origDemo,
      currentTeamId: currDemo,
      history: mappedHistory,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    });
  }
  if (demoTransferRows.length > 0) {
    await db.insert(pickTransfers).values(demoTransferRows);
  }
  console.log(`7. Inserted ${demoPickRows.length} draft picks (2026 R1–R5 complete, R6 #${lastR5PickNum + 1} on clock; 2027–2028 ready) and ${demoTransferRows.length} pick transfers.`);

  // ── 8. Seed draft_auto_pick_queue for VV (6 top Demo FAs) ──────────────────
  const vvTeam = demoByShort.get('VV');
  const demoFreeAgents = await db
    .select({
      id: players.id,
      overall: players.overall,
      espnId: players.espnId,
    })
    .from(players)
    .where(and(eq(players.leagueId, DEMO), isNull(players.teamId)));

  const rankedFAs = demoFreeAgents
    .filter(p => p.espnId)
    .sort((a, b) => (parseInt(b.overall ?? '0') || 0) - (parseInt(a.overall ?? '0') || 0))
    .slice(0, 6);

  if (vvTeam && rankedFAs.length > 0) {
    await db.insert(draftAutoPickQueue).values(
      rankedFAs.map((fa, idx) => ({
        leagueId: DEMO,
        teamId: vvTeam.id,
        playerId: fa.id,
        year: 2026,
        draftType: 'free_agent',
        sortOrder: idx,
        touch_id: TOUCH_ID,
        touch_dt: new Date(),
      })),
    );
  }
  console.log(`8. Seeded ${rankedFAs.length} auto-pick queue players for VV.`);

  // ── 9. Clean & update Demo rules ───────────────────────────────────────────
  await db.delete(rules).where(
    and(
      eq(rules.leagueId, DEMO),
      inArray(rules.rule, [
        'leauge_name',
        'draft_complete_2026',
        'cron_last_active_pick_2026',
        'cuts_year',
        'cuts_due_date',
        'draft_year',
        'draft_start_date',
        'draft_clock_round_1',
        'draft_clock_round_3',
        'fa_pickup_fee',
        'fa_trade_deadline',
        'player_sync',
        'schedule_due',
      ]),
    ),
  );

  const thirtyDaysOut = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const cutsDueFormatted = ENABLE_LIVE_DEMO_CLOCKS
    ? `${thirtyDaysOut.getMonth() + 1}/${thirtyDaysOut.getDate()}/${thirtyDaysOut.getFullYear()}`
    : '';
  const nowSyncFormatted = new Date().toLocaleString('en-US', {
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  await db.insert(rules).values([
    { leagueId: DEMO, year: null, rule: 'cuts_year', value: '2026', desc: 'Current active season year', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'cuts_due_date', value: cutsDueFormatted, desc: 'Roster cuts submission deadline', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'draft_year', value: '2026', desc: 'Active draft year', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'draft_start_date', value: draftStartIso, desc: 'Official draft start timestamp', touch_id: TOUCH_ID },
    ...(!ENABLE_LIVE_DEMO_CLOCKS
      ? [{ leagueId: DEMO, year: null, rule: 'draft_complete_2026', value: '1', desc: 'Pause production draft cron on Demo until guards deploy', touch_id: TOUCH_ID }]
      : []),
    { leagueId: DEMO, year: null, rule: 'draft_clock_round_1', value: '1440', desc: 'Draft clock minutes (Rounds 1-2)', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'draft_clock_round_3', value: '720', desc: 'Draft clock minutes (Rounds 3+)', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'fa_pickup_fee', value: '10', desc: 'Free agent pickup fee ($)', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'fa_trade_deadline', value: '2026-11-03T16:00:00-05:00', desc: 'Trade deadline', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'player_sync', value: nowSyncFormatted, desc: 'Last player roster sync', touch_id: TOUCH_ID },
    { leagueId: DEMO, year: null, rule: 'schedule_due', value: '1', desc: 'NFL week offset', touch_id: TOUCH_ID },
  ]);
  console.log(`9. Updated Demo rules (liveDemoClocks=${ENABLE_LIVE_DEMO_CLOCKS}).`);

  // ── 10. Seed valid Demo trade_block (12 entries matching actual players) ───
  const targetTradeTeams = ['VV', 'AFL', 'LM', 'OBG', 'LV', 'DC', 'TC', 'CT'];
  const askingPool = [
    '1st round pick + starter',
    '2nd round pick',
    'Package deal or young WR',
    '1st + starting CB',
    'Best offer (pick or LB)',
    'Starter + 3rd round pick',
    '2 picks or WR swap',
    'Elite OL or 1st round pick',
    '2nd + depth DL',
    'QB or 1st round pick',
    'Edge rusher or 2nd',
    'Open to all offers',
  ];

  const allRosteredDemo = await db
    .select({
      id: players.id,
      identity: players.identity,
      name: players.name,
      position: players.position,
      overall: players.overall,
      espnId: players.espnId,
      teamId: players.teamId,
    })
    .from(players)
    .where(and(eq(players.leagueId, DEMO), sql`${players.teamId} IS NOT NULL`, eq(players.isIR, false)));

  const tbInserts = [];
  let askIdx = 0;
  for (const ts of targetTradeTeams) {
    const team = demoByShort.get(ts);
    if (!team) continue;
    const candidates = allRosteredDemo
      .filter(p => p.teamId === team.id && p.identity && p.espnId)
      .sort((a, b) => (parseInt(b.overall ?? '0') || 0) - (parseInt(a.overall ?? '0') || 0));
    const takeCount = tbInserts.length < 8 ? 2 : 1;
    for (const p of candidates.slice(0, takeCount)) {
      if (tbInserts.length >= 12) break;
      tbInserts.push({
        leagueId: DEMO,
        playerId: p.identity!,
        playerName: p.name,
        team: team.teamshort!,
        position: p.position ?? '',
        asking: askingPool[askIdx++ % askingPool.length],
        touch_id: TOUCH_ID,
        touch_dt: new Date(),
      });
    }
  }
  if (tbInserts.length > 0) {
    await db.insert(tradeBlock).values(tbInserts);
  }
  console.log(`10. Seeded ${tbInserts.length} valid Demo trade_block entries.`);

  // ── 11. Seed Demo cuts (2025 history + 12 teams for 2026, excluding VV) ────
  const gflCuts2025 = await db
    .select()
    .from(cuts)
    .where(and(eq(cuts.leagueId, GFL), eq(cuts.year, 2025)));

  const demoCutsRows = [];
  for (const { id: _id, leagueId: _l, teamId, touch_dt: _td, touch_id: _ti, ...rest } of gflCuts2025) {
    const mappedTid = teamId ? teamMap.get(teamId) ?? null : null;
    if (!mappedTid) continue;
    demoCutsRows.push({
      ...rest,
      leagueId: DEMO,
      teamId: mappedTid,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    });
  }

  // Add 2026 cuts for 12 non-VV teams (22 Protected + 5 Pullback each)
  const fullRosterDemo = await db
    .select({
      teamId: players.teamId,
      first: players.first,
      last: players.last,
      age: players.age,
      offense: players.offense,
      defense: players.defense,
      special: players.special,
      overall: players.overall,
    })
    .from(players)
    .where(and(eq(players.leagueId, DEMO), sql`${players.teamId} IS NOT NULL`));

  const cutTeams = demoTeams
    .filter(t => t.teamshort?.toUpperCase() !== 'VV')
    .slice(0, 12);

  for (const t of cutTeams) {
    const roster = fullRosterDemo
      .filter(p => p.teamId === t.id)
      .sort((a, b) => (parseInt(b.overall ?? '0') || 0) - (parseInt(a.overall ?? '0') || 0));
    const chosen = roster.slice(0, 27);
    chosen.forEach((p, idx) => {
      demoCutsRows.push({
        leagueId: DEMO,
        year: 2026,
        teamId: t.id,
        firstName: p.first ?? '',
        lastName: p.last ?? '',
        age: p.age ?? null,
        offense: p.offense ?? '',
        defense: p.defense ?? '',
        special: p.special ?? '',
        status: idx < 22 ? 'Protected' : 'Pullback',
        datetime: new Date(),
        touch_id: TOUCH_ID,
        touch_dt: new Date(),
      });
    });
  }
  for (let i = 0; i < demoCutsRows.length; i += BATCH) {
    await db.insert(cuts).values(demoCutsRows.slice(i, i + BATCH));
  }
  console.log(`11. Inserted ${demoCutsRows.length} cuts rows (2025 history + 12 teams for 2026; VV left editable).`);

  // ── 12. Seed Demo polls (open, closed, runoff_needed + child runoff) ───────
  const now = Date.now();
  const nonVvTeams = demoTeams.filter(t => t.teamshort?.toUpperCase() !== 'VV');

  // Poll 1: Open Rule Change (11 votes, VV unvoted)
  const [openPoll] = await db
    .insert(polls)
    .values({
      leagueId: DEMO,
      title: 'Expand Injured Reserve (IR) Slots from 5 to 6 Players',
      description:
        'Proposal to increase maximum Injured Reserve roster slots from 5 to 6 beginning in the 2027 season to better accommodate late-season NFL injuries.',
      pollType: 'rule_change',
      status: 'open',
      effectiveSeason: 2027,
      constitutionRef: 'Section C4 — Roster & IR',
      eligibleTeamCount: demoTeams.length,
      closesAt: new Date(now + 10 * 24 * 60 * 60 * 1000),
      createdBy: 'Frank Vitale',
      touch_id: TOUCH_ID,
    })
    .returning();

  const openOpts = await db
    .insert(pollOptions)
    .values([
      { leagueId: DEMO, pollId: openPoll.id, label: 'Yes — Expand IR to 6 slots', sortOrder: 0, touch_id: TOUCH_ID },
      { leagueId: DEMO, pollId: openPoll.id, label: 'No — Keep IR at 5 slots', sortOrder: 1, touch_id: TOUCH_ID },
      { leagueId: DEMO, pollId: openPoll.id, label: 'Abstain', sortOrder: 2, touch_id: TOUCH_ID },
    ])
    .returning();

  const openVoteDistribution = [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 2]; // 7 Yes, 3 No, 1 Abstain
  await db.insert(pollVotes).values(
    openVoteDistribution.map((optIdx, idx) => ({
      leagueId: DEMO,
      pollId: openPoll.id,
      optionId: openOpts[optIdx].id,
      teamId: nonVvTeams[idx].id,
      castBy: nonVvTeams[idx].coach ?? 'Demo Coach',
      isProxy: false,
      votedAt: new Date(now - (12 - idx) * 60 * 60 * 1000),
      touch_id: TOUCH_ID,
    })),
  );

  // Poll 2: Closed / Ratified Rule Change (15 votes including VV)
  const twentyDaysAgo = new Date(now - 20 * 24 * 60 * 60 * 1000);
  const [closedPoll] = await db
    .insert(polls)
    .values({
      leagueId: DEMO,
      title: 'Reduce Rounds 3+ Draft Clock from 16 Hours to 12 Hours',
      description:
        'Shortens the pick clock in Rounds 3 and later from 16 hours to 12 hours to keep the multi-round draft moving smoothly.',
      pollType: 'rule_change',
      status: 'closed',
      effectiveSeason: 2026,
      constitutionRef: 'Section D2 — Draft Clock',
      eligibleTeamCount: demoTeams.length,
      closesAt: twentyDaysAgo,
      closedAt: twentyDaysAgo,
      createdAt: new Date(now - 34 * 24 * 60 * 60 * 1000),
      createdBy: 'Giovanni Rossi',
      touch_id: TOUCH_ID,
    })
    .returning();

  const closedOpts = await db
    .insert(pollOptions)
    .values([
      { leagueId: DEMO, pollId: closedPoll.id, label: 'Yes — 12-hour clock in Rounds 3+', sortOrder: 0, touch_id: TOUCH_ID },
      { leagueId: DEMO, pollId: closedPoll.id, label: 'No — Keep 16-hour clock', sortOrder: 1, touch_id: TOUCH_ID },
    ])
    .returning();

  await db
    .update(polls)
    .set({ winnerOptionId: closedOpts[0].id })
    .where(and(eq(polls.id, closedPoll.id), eq(polls.leagueId, DEMO)));

  await db.insert(pollVotes).values(
    demoTeams.slice(0, 15).map((t, idx) => ({
      leagueId: DEMO,
      pollId: closedPoll.id,
      optionId: closedOpts[idx < 12 ? 0 : 1].id,
      teamId: t.id,
      castBy: t.coach ?? 'Demo Coach',
      isProxy: false,
      votedAt: new Date(now - (30 - idx) * 24 * 60 * 60 * 1000),
      touch_id: TOUCH_ID,
    })),
  );

  // Poll 3 (runoff_needed parent) + Poll 4 (closed child runoff)
  const fortyDaysAgo = new Date(now - 40 * 24 * 60 * 60 * 1000);
  const [parentPoll] = await db
    .insert(polls)
    .values({
      leagueId: DEMO,
      title: '2027 Draft Start Weekend',
      description: 'Select the preferred opening weekend for the 2027 Free Agent Draft.',
      pollType: 'general',
      status: 'runoff_needed',
      effectiveSeason: 2027,
      eligibleTeamCount: demoTeams.length,
      closesAt: fortyDaysAgo,
      closedAt: fortyDaysAgo,
      createdAt: new Date(now - 47 * 24 * 60 * 60 * 1000),
      createdBy: 'Frank Vitale',
      touch_id: TOUCH_ID,
    })
    .returning();

  const parentOpts = await db
    .insert(pollOptions)
    .values([
      { leagueId: DEMO, pollId: parentPoll.id, label: 'Last Weekend of April', sortOrder: 0, touch_id: TOUCH_ID },
      { leagueId: DEMO, pollId: parentPoll.id, label: 'First Weekend of May', sortOrder: 1, touch_id: TOUCH_ID },
      { leagueId: DEMO, pollId: parentPoll.id, label: 'Second Weekend of May', sortOrder: 2, touch_id: TOUCH_ID },
    ])
    .returning();

  const parentSplit = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2]; // 6 / 5 / 4
  await db.insert(pollVotes).values(
    parentSplit.map((optIdx, idx) => ({
      leagueId: DEMO,
      pollId: parentPoll.id,
      optionId: parentOpts[optIdx].id,
      teamId: demoTeams[idx].id,
      castBy: demoTeams[idx].coach ?? 'Demo Coach',
      isProxy: false,
      votedAt: new Date(now - 43 * 24 * 60 * 60 * 1000),
      touch_id: TOUCH_ID,
    })),
  );

  const thirtyThreeDaysAgo = new Date(now - 33 * 24 * 60 * 60 * 1000);
  const [runoffPoll] = await db
    .insert(polls)
    .values({
      leagueId: DEMO,
      title: 'Runoff: 2027 Draft Start Weekend',
      description: 'Top-two runoff from the 2027 Draft Start Weekend poll.',
      pollType: 'general',
      status: 'closed',
      effectiveSeason: 2027,
      parentPollId: parentPoll.id,
      eligibleTeamCount: demoTeams.length,
      closesAt: thirtyThreeDaysAgo,
      closedAt: thirtyThreeDaysAgo,
      createdAt: new Date(now - 39 * 24 * 60 * 60 * 1000),
      createdBy: 'Frank Vitale',
      touch_id: TOUCH_ID,
    })
    .returning();

  const runoffOpts = await db
    .insert(pollOptions)
    .values([
      { leagueId: DEMO, pollId: runoffPoll.id, label: 'Last Weekend of April', sortOrder: 0, touch_id: TOUCH_ID },
      { leagueId: DEMO, pollId: runoffPoll.id, label: 'First Weekend of May', sortOrder: 1, touch_id: TOUCH_ID },
    ])
    .returning();

  await db
    .update(polls)
    .set({ winnerOptionId: runoffOpts[0].id })
    .where(and(eq(polls.id, runoffPoll.id), eq(polls.leagueId, DEMO)));

  await db.insert(pollVotes).values(
    demoTeams.slice(0, 14).map((t, idx) => ({
      leagueId: DEMO,
      pollId: runoffPoll.id,
      optionId: runoffOpts[idx < 9 ? 0 : 1].id,
      teamId: t.id,
      castBy: t.coach ?? 'Demo Coach',
      isProxy: false,
      votedAt: new Date(now - 35 * 24 * 60 * 60 * 1000),
      touch_id: TOUCH_ID,
    })),
  );
  console.log('12. Seeded 4 Demo polls (1 open, 1 closed rule_change, 1 runoff_needed + 1 closed child runoff).');

  // ── 13. Rebuild Demo transactions (all 6 types, scrubbed of GFL names) ─────
  const gflTx = await db.select().from(transactions).where(eq(transactions.leagueId, GFL));

  const scrubTeamText = (text: string | null): string | null => {
    if (!text) return text;
    return text
      .replace(/\bJefferson\b/gi, lmTeam?.name ?? 'London')
      .replace(/\bJustin\b/gi, lmTeam?.name ?? 'London')
      .replace(/\bTinton Falls\b/gi, ptDemo?.name ?? 'Pyongyang')
      .replace(/\bGotham City\b/gi, ctTeam?.name ?? 'Carolina')
      .replace(/\bPyongyang\s+/g, 'Pyongyang ')
      .replace(/\bGFL\b/g, 'AFL');
  };

  const mapTeamField = (val: string | null): string | null => {
    if (!val) return val;
    const trimmed = val.trim();
    const mapped = gflTeamNameToDemoName.get(trimmed.toLowerCase());
    return mapped ?? trimmed;
  };

  const mapOwner = (owner: string | null, fromTeam: string | null, toTeam: string | null): string | null => {
    if (!owner) return null;
    const mapped = gflCoachToDemoCoach.get(owner.trim().toLowerCase());
    if (mapped) return mapped;
    const targetTeam =
      (toTeam && demoTeamByName.get(toTeam.trim().toLowerCase())) ||
      (fromTeam && demoTeamByName.get(fromTeam.trim().toLowerCase()));
    return targetTeam?.coach ?? 'Demo Commissioner';
  };

  // Sort descending by date so we can flag 2 recent 2026 entries (1 ADD, 1 TRADE) as Pending
  const sortedGflTx = [...gflTx].sort((a, b) => +new Date(b.date) - +new Date(a.date));
  let pendingAddSet = false;
  let pendingTradeSet = false;

  const demoTxRows = sortedGflTx.map(({ id: _id, leagueId: _l, pickIds: _p, touch_dt: _td, touch_id: _ti, ...rest }) => {
    const mappedFrom = mapTeamField(rest.fromTeam);
    const mappedTo = mapTeamField(rest.toTeam);
    const mappedOwner = mapOwner(rest.owner, mappedFrom, mappedTo);

    let status = rest.status;
    if (rest.season === 2026 && rest.type === 'ADD' && !pendingAddSet) {
      status = 'Pending';
      pendingAddSet = true;
    } else if (rest.type === 'TRADE' && !pendingTradeSet) {
      status = 'Pending';
      pendingTradeSet = true;
    }

    return {
      ...rest,
      leagueId: DEMO,
      fromTeam: mappedFrom,
      toTeam: mappedTo,
      owner: mappedOwner,
      description: scrubTeamText(rest.description),
      conditionalDetails: scrubTeamText(rest.conditionalDetails),
      status,
      pickIds: null,
      touch_id: TOUCH_ID,
      touch_dt: new Date(),
    };
  });

  for (let i = 0; i < demoTxRows.length; i += BATCH) {
    await db.insert(transactions).values(demoTxRows.slice(i, i + BATCH));
  }
  console.log(`13. Inserted ${demoTxRows.length} scrubbed Demo transactions (all 6 types, 2 recent Pending).`);

  // ── 14. Upload sample COAs + sample box score & seed clean AFL resources ───
  let sampleBoxScoreUrl: string | null = null;
  const coaTeamShorts = ['VV', 'AFL', 'OBG', 'LV', 'LM', 'TC', 'CT', 'DC'];

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    // Clear coa_last_sync on all Demo teams first so only the 8 synced teams have timestamps
    await db
      .update(teams)
      .set({ coa_last_sync: null })
      .where(eq(teams.leagueId, DEMO));

    for (let i = 0; i < coaTeamShorts.length; i++) {
      const t = demoByShort.get(coaTeamShorts[i].toUpperCase());
      if (!t) continue;
      const pathname = `${DEMO}/${formatCoaFilename(t.name)}`;
      const content = buildSampleCoaContent(t.name, t.nickname, t.coach);
      await put(pathname, content, {
        access: 'public',
        allowOverwrite: true,
        contentType: 'text/plain',
      });
      const syncDate = new Date(now - (i + 1) * 14 * 60 * 60 * 1000);
      await db
        .update(teams)
        .set({ coa_last_sync: syncDate, touch_id: TOUCH_ID, touch_dt: new Date() })
        .where(and(eq(teams.id, t.id), eq(teams.leagueId, DEMO)));
    }

    const boxBlob = await put(`${DEMO}/sample-box-score.txt`, SAMPLE_BOX_SCORE, {
      access: 'public',
      allowOverwrite: true,
      contentType: 'text/plain',
    });
    sampleBoxScoreUrl = boxBlob.url;
    console.log(`14a. Uploaded ${coaTeamShorts.length} sample .COA files and sample box score to Vercel Blob.`);
  } else {
    console.warn('14a. BLOB_READ_WRITE_TOKEN not set — skipped Vercel Blob uploads.');
  }

  const demoResourceRows = [
    {
      leagueId: DEMO,
      group: 'Game & Reference',
      title: 'Player Photos',
      url: PHOTOS_BLOB_URL,
      sortOrder: 1,
      touch_id: TOUCH_ID,
    },
    ...(sampleBoxScoreUrl
      ? [
          {
            leagueId: DEMO,
            group: 'Game & Reference',
            title: 'Sample Box Score (Try Press Box)',
            url: sampleBoxScoreUrl,
            sortOrder: 2,
            touch_id: TOUCH_ID,
          },
        ]
      : []),
    {
      leagueId: DEMO,
      group: 'Game & Reference',
      title: 'AFL Front Office User Manual',
      url: '/manual',
      sortOrder: 3,
      touch_id: TOUCH_ID,
    },
    {
      leagueId: DEMO,
      group: 'Game & Reference',
      title: 'Action! PC Football (DK Sports)',
      url: 'https://www.dksports.com/football.htm',
      sortOrder: 4,
      touch_id: TOUCH_ID,
    },
    {
      leagueId: DEMO,
      group: 'Season Downloads',
      title: '2026 AFL Standings & Playoff Picture',
      url: '/standings',
      sortOrder: 5,
      touch_id: TOUCH_ID,
    },
    {
      leagueId: DEMO,
      group: 'Season Downloads',
      title: '2026 AFL Official Schedule',
      url: '/schedule',
      sortOrder: 6,
      touch_id: TOUCH_ID,
    },
  ];
  await db.insert(resources).values(demoResourceRows);
  console.log(`14b. Inserted ${demoResourceRows.length} clean AFL Demo resources.`);

  console.log('=== Demo League Seed Complete ===');
  process.exit(0);
}

main().catch(err => {
  console.error('Demo seed failed:', err);
  process.exit(1);
});
