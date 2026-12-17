import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { cuts, teams, rules, players, transactions } from '@/schema';
import { eq, and, asc, sql, gt, inArray, notInArray } from 'drizzle-orm';
import { getLeagueId } from '@/lib/getLeagueId';
import { logSystemEvent } from '@/lib/db-helpers';
import { auth } from '@/auth';
import { isPrivileged } from '@/lib/auth';
import { revalidateTag, unstable_cache } from 'next/cache';
import { getPlayers } from '@/lib/players';
import { getPickupTransactionsForCuts } from '@/lib/transactions';
import { FA_DEADLINE_RULE, parseFaDeadline } from '@/lib/pickupRules';
import {
  parseCutsConfig,
  isCutsDeadlinePassed,
  findPostDeadlineInjuryPickupNames,
  resolveLockedCutIdentities,
  getCutPartialKey,
  getCutPlayerNormalizedName,
} from '@/lib/cutSelections';

const _getLeagueRulesForCuts = unstable_cache(
  async (leagueId: number) => {
    return db
      .select({ rule: rules.rule, value: rules.value, year: rules.year })
      .from(rules)
      .where(eq(rules.leagueId, leagueId))
      .orderBy(asc(rules.year), asc(rules.rule));
  },
  ['cuts-post-rules-v2'],
  { revalidate: 60, tags: ['rules'] },
);

function extractFaDeadlineRule(
  ruleRows: Array<{ rule: string; value: string; year: number | null }>,
): string | null {
  const globalRow = ruleRows.find((r) => r.rule === FA_DEADLINE_RULE && r.year === null);
  if (globalRow) return globalRow.value;
  const anyRow = ruleRows.find((r) => r.rule === FA_DEADLINE_RULE);
  return anyRow ? anyRow.value : null;
}

const _getTeamCutHistory = unstable_cache(
  async (leagueId: number, teamUpper: string) => {
    return db
      .select({
        year: cuts.year,
        firstName: cuts.firstName,
        lastName: cuts.lastName,
        status: cuts.status,
        datetime: cuts.datetime,
      })
      .from(cuts)
      .innerJoin(teams, and(eq(cuts.teamId, teams.id), eq(teams.leagueId, leagueId)))
      .where(and(eq(cuts.leagueId, leagueId), sql`upper(${teams.teamshort}) = ${teamUpper}`))
      .orderBy(asc(cuts.year));
  },
  ['cuts-team-history-v1'],
  { revalidate: 3600, tags: ['cuts'] },
);

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const team = searchParams.get('team');
  const yearParam = searchParams.get('year');
  const yearsOnly = searchParams.get('yearsOnly') === 'true';
  const historyMode = searchParams.get('history') === 'true';

  try {
    const leagueId = await getLeagueId();

    if (yearsOnly) {
      const rows = await db
        .selectDistinct({ year: cuts.year })
        .from(cuts)
        .where(eq(cuts.leagueId, leagueId))
        .orderBy(asc(cuts.year));
      const years = rows.map(r => String(r.year)).filter(Boolean);
      return NextResponse.json({ years });
    }

    if (historyMode) {
      if (typeof team !== 'string' || !team.trim() || team.trim().length > 50) {
        return NextResponse.json({ error: 'Invalid team' }, { status: 400 });
      }
      const rows = await _getTeamCutHistory(leagueId, team.trim().toUpperCase());
      return NextResponse.json(
        {
          history: rows.map(r => ({
            year: r.year,
            firstName: r.firstName,
            lastName: r.lastName,
            status: (r.status || '').trim().toLowerCase(),
            datetime: r.datetime ? new Date(r.datetime).toISOString() : null,
          })),
        },
        { headers: { 'Cache-Control': 'private, max-age=30, stale-while-revalidate=60' } },
      );
    }

    const year = yearParam ? parseInt(yearParam) : null;
    if (!year) return NextResponse.json({ summary: {}, selections: {}, lastUpdated: '' });

    const [rows, ruleRows, privilegedForTeam] = await Promise.all([
      db.select({
        teamshort: teams.teamshort,
        firstName: cuts.firstName,
        lastName: cuts.lastName,
        age: cuts.age,
        offense: cuts.offense,
        defense: cuts.defense,
        special: cuts.special,
        status: cuts.status,
        datetime: cuts.datetime,
      })
      .from(cuts)
      .leftJoin(teams, eq(cuts.teamId, teams.id))
      .where(and(eq(cuts.leagueId, leagueId), eq(cuts.year, year))),
      team ? _getLeagueRulesForCuts(leagueId) : Promise.resolve([]),
      team ? isPrivileged() : Promise.resolve(false),
    ]);

    const leagueSummary: Record<string, { protected: number; pullback: number; lastUpdated: string }> = {};
    const selections: Record<string, string> = {};
    let lastTime = '';

    for (const row of rows) {
      const rowTeam = row.teamshort || '';
      const status = (row.status || '').trim().toLowerCase();
      const dt = row.datetime ? new Date(row.datetime).toLocaleString('en-US', { timeZone: 'America/New_York' }) : '';

      // League summary
      if (rowTeam) {
        if (!leagueSummary[rowTeam]) leagueSummary[rowTeam] = { protected: 0, pullback: 0, lastUpdated: '' };
        if (status === 'protected') leagueSummary[rowTeam].protected++;
        if (status === 'pullback') leagueSummary[rowTeam].pullback++;
        if (dt && (!leagueSummary[rowTeam].lastUpdated || dt > leagueSummary[rowTeam].lastUpdated)) {
          leagueSummary[rowTeam].lastUpdated = dt;
        }
      }

      // Player selections for requested team
      if (team && rowTeam.toLowerCase() === team.trim().toLowerCase()) {
        const identity = [
          row.firstName, row.lastName, row.age,
          row.offense, row.defense, row.special,
        ].map(v => String(v || '').trim().toLowerCase()).join('|');
        selections[identity] = status;
        if (dt && (!lastTime || dt > lastTime)) lastTime = dt;
      }
    }

    let lockedInjuryPickups: string[] = [];
    if (team) {
      const cfg = parseCutsConfig(ruleRows);
      const faDeadlineRaw = extractFaDeadlineRule(ruleRows);
      const deadline = parseFaDeadline(faDeadlineRaw);
      if (cfg.cutsYear && String(year) === cfg.cutsYear && deadline) {
        const [allPlayers, pickupTxs] = await Promise.all([
          getPlayers(leagueId),
          getPickupTransactionsForCuts(leagueId, deadline.toISOString()),
        ]);
        const teamUpper = team.trim().toUpperCase();
        const teamPlayers = allPlayers.filter((p) => (p.team || '').toUpperCase() === teamUpper);
        if (teamPlayers.length > 0) {
          const lockedNames = findPostDeadlineInjuryPickupNames({
            transactions: pickupTxs,
            teamIdentifiers: [team.trim(), teamPlayers[0]?.teamName],
            faDeadlineRaw,
            seasonYear: year,
          });
          lockedInjuryPickups = Array.from(resolveLockedCutIdentities(teamPlayers, lockedNames));
        }
      }
    }

    return NextResponse.json(
      {
        summary: leagueSummary,
        selections,
        lastUpdated: lastTime,
        lockedInjuryPickups,
        ...(team ? { isPrivileged: privilegedForTeam } : {}),
      },
      { headers: { 'Cache-Control': 'private, max-age=30, stale-while-revalidate=60' } },
    );
  } catch (err: unknown) {
    console.error('[Cuts GET]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Internal Server Error', summary: {}, selections: {} }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { team, year, selections } = await req.json();

    if (typeof team !== 'string' || !team.trim() || team.trim().length > 50) {
      return NextResponse.json({ error: 'Invalid team' }, { status: 400 });
    }
    const yearInt = parseInt(String(year ?? ''), 10);
    if (!Number.isInteger(yearInt) || yearInt < 2000 || yearInt > 2100) {
      return NextResponse.json({ error: 'Invalid year' }, { status: 400 });
    }
    if (!Array.isArray(selections) || selections.length > 200) {
      return NextResponse.json({ error: 'Invalid selections payload' }, { status: 400 });
    }

    const ALLOWED_STATUSES = new Set(['protected', 'pullback', 'cut']);
    const normalizedSelections: Array<{ identity: string; status: 'protected' | 'pullback' | 'cut' }> = [];
    for (const sel of selections) {
      if (!sel || typeof sel !== 'object') {
        return NextResponse.json({ error: 'Invalid selection entry' }, { status: 400 });
      }
      const identity = typeof sel.identity === 'string' ? sel.identity.trim() : '';
      const status = typeof sel.status === 'string' ? sel.status.trim().toLowerCase() : '';
      const identityParts = identity.split('|');
      if (!identity || identity.length > 512 || identityParts.length !== 6 || !ALLOWED_STATUSES.has(status)) {
        return NextResponse.json({ error: 'Invalid selection identity or status' }, { status: 400 });
      }
      normalizedSelections.push({ identity, status: status as 'protected' | 'pullback' | 'cut' });
    }

    const leagueId = await getLeagueId();

    // Verify caller owns this team unless admin/commissioner
    const callerTeamshort = (session.user as { id?: string }).id || '';
    const privileged = await isPrivileged();
    if (!privileged && callerTeamshort.toLowerCase() !== team.trim().toLowerCase()) {
      return NextResponse.json({ error: 'Forbidden: you can only submit cuts for your own team' }, { status: 403 });
    }

    const protCount = normalizedSelections.filter(s => s.status === 'protected').length;
    const pullCount = normalizedSelections.filter(s => s.status === 'pullback').length;

    const ruleRows = await _getLeagueRulesForCuts(leagueId);
    const cfg = parseCutsConfig(ruleRows);

    if (!privileged) {
      if (cfg.cutsYear && String(yearInt) !== cfg.cutsYear) {
        return NextResponse.json({ error: 'Cuts can only be submitted for the active season.' }, { status: 403 });
      }
      if (isCutsDeadlinePassed(cfg.cutsDueDate)) {
        return NextResponse.json({ error: 'Cuts deadline has passed.' }, { status: 403 });
      }
      if (protCount > cfg.protectedLimit) {
        return NextResponse.json({ error: `Limit ${cfg.protectedLimit} Protected players exceeded.` }, { status: 400 });
      }
      if (pullCount > cfg.pullbackLimit) {
        return NextResponse.json({ error: `Limit ${cfg.pullbackLimit} Pullback players exceeded.` }, { status: 400 });
      }
      const keptQBs = normalizedSelections.filter(s => {
        if (s.status !== 'protected' && s.status !== 'pullback') return false;
        const off = (s.identity.split('|')[3] || '').trim().toLowerCase();
        return off === 'qb';
      }).length;
      if (keptQBs > 2) {
        return NextResponse.json({ error: 'You can only keep a maximum of 2 QBs.' }, { status: 400 });
      }
    }

    // upper() on both sides — some leagues have mixed-case teamshort seeds
    const teamRow = await db.select({ id: teams.id, name: teams.name, teamshort: teams.teamshort })
      .from(teams)
      .where(and(sql`upper(${teams.teamshort}) = ${team.trim().toUpperCase()}`, eq(teams.leagueId, leagueId)))
      .limit(1);

    if (!teamRow[0]) return NextResponse.json({ error: 'Team not found' }, { status: 400 });
    const teamId = teamRow[0].id;
    const touchActor = callerTeamshort || team.trim();

    let injuryOverrideNote = '';
    let lockedIdentities = new Set<string>();
    const lockedPartialKeys = new Set<string>();
    const lockedPlayerNames = new Set<string>();

    const matchesLockedTarget = (idLower: string): boolean => {
      if (lockedIdentities.has(idLower)) return true;
      const parts = idLower.split('|');
      if (parts.length >= 6) {
        const pk = getCutPartialKey(parts[0], parts[1], parts[3], parts[4], parts[5]);
        if (lockedPartialKeys.has(pk)) return true;
      }
      const normName = getCutPlayerNormalizedName({ identity: idLower });
      return normName !== '' && lockedPlayerNames.has(normName);
    };

    if (cfg.cutsYear && String(yearInt) === cfg.cutsYear) {
      const faDeadlineRaw = extractFaDeadlineRule(ruleRows);
      const deadline = parseFaDeadline(faDeadlineRaw);
      if (deadline) {
        const [txRows, teamPlayers] = await Promise.all([
          db
            .select({
              type: transactions.type,
              date: transactions.date,
              toTeam: transactions.toTeam,
              description: transactions.description,
              season: transactions.season,
            })
            .from(transactions)
            .where(and(
              eq(transactions.leagueId, leagueId),
              inArray(transactions.type, ['INJURY PICKUP', 'ADD']),
              gt(transactions.date, deadline),
            )),
          db
            .select({
              identity: players.identity,
              name: players.name,
              first: players.first,
              last: players.last,
              age: players.age,
              offense: players.offense,
              defense: players.defense,
              special: players.special,
            })
            .from(players)
            .where(and(eq(players.leagueId, leagueId), eq(players.teamId, teamId))),
        ]);

        const lockedNames = findPostDeadlineInjuryPickupNames({
          transactions: txRows,
          teamIdentifiers: [teamRow[0].teamshort, teamRow[0].name],
          faDeadlineRaw,
          seasonYear: yearInt,
        });
        lockedIdentities = resolveLockedCutIdentities(teamPlayers, lockedNames);
        if (lockedIdentities.size > 0) {
          for (const lockedId of lockedIdentities) {
            const parts = lockedId.split('|');
            if (parts.length >= 6) {
              lockedPartialKeys.add(getCutPartialKey(parts[0], parts[1], parts[3], parts[4], parts[5]));
            }
            const normName = getCutPlayerNormalizedName({ identity: lockedId });
            if (normName) lockedPlayerNames.add(normName);
          }
          const matchedLocked = normalizedSelections.filter((sel) =>
            matchesLockedTarget(sel.identity.toLowerCase()),
          );
          if (matchedLocked.length > 0) {
            if (!privileged) {
              return NextResponse.json(
                {
                  error:
                    'Players picked up for injury after the free agent deadline return to Free Agency when healed and cannot be marked as protected, pullback, or cut.',
                },
                { status: 400 },
              );
            }
            injuryOverrideNote = ` [Commissioner injury-pickup override: ${matchedLocked.length}]`;
          }
        }
      }
    }

    // Delete existing cuts for this team/year, preserving any prior commissioner
    // overrides on locked injury pickups when a non-privileged coach saves.
    await db.transaction(async (tx) => {
      let preservedOverrideIds: number[] = [];
      if (!privileged && lockedIdentities.size > 0) {
        const existingRows = await tx
          .select({
            id: cuts.id,
            firstName: cuts.firstName,
            lastName: cuts.lastName,
            age: cuts.age,
            offense: cuts.offense,
            defense: cuts.defense,
            special: cuts.special,
            status: cuts.status,
          })
          .from(cuts)
          .where(and(
            eq(cuts.leagueId, leagueId),
            eq(cuts.teamId, teamId),
            eq(cuts.year, yearInt),
          ));
        preservedOverrideIds = existingRows
          .filter((r) => {
            const st = (r.status || '').trim().toLowerCase();
            if (st !== 'protected' && st !== 'pullback') return false;
            const rowId = [
              r.firstName, r.lastName, r.age,
              r.offense, r.defense, r.special,
            ].map((v) => String(v || '').trim().toLowerCase()).join('|');
            return matchesLockedTarget(rowId);
          })
          .map((r) => r.id);
      }

      const deleteConditions = [
        eq(cuts.leagueId, leagueId),
        eq(cuts.teamId, teamId),
        eq(cuts.year, yearInt),
      ];
      if (preservedOverrideIds.length > 0) {
        deleteConditions.push(notInArray(cuts.id, preservedOverrideIds));
      }

      await tx.delete(cuts).where(and(...deleteConditions));

      if (normalizedSelections.length > 0) {
        const now = new Date();
        const rows = normalizedSelections.map((sel) => {
          const parts = sel.identity.split('|');
          const statusFormatted = sel.status.charAt(0).toUpperCase() + sel.status.slice(1);
          return {
            leagueId,
            teamId,
            year: yearInt,
            firstName: parts[0] || null,
            lastName: parts[1] || null,
            age: parts[2] ? parseInt(parts[2], 10) || null : null,
            offense: parts[3] || null,
            defense: parts[4] || null,
            special: parts[5] || null,
            status: statusFormatted,
            datetime: now,
            touch_dt: now,
            touch_id: touchActor,
          };
        });
        await tx.insert(cuts).values(rows);
      }
    });

    revalidateTag('cuts', 'max');
    await logSystemEvent(touchActor, team.trim(), 'CUTS_SUBMITTED', `Year ${yearInt}: ${protCount} protected, ${pullCount} pullback${injuryOverrideNote}`, leagueId);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('[Cuts POST]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
