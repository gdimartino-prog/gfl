import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { cuts, teams, rules } from '@/schema';
import { eq, and, asc, sql } from 'drizzle-orm';
import { getLeagueId } from '@/lib/getLeagueId';
import { logSystemEvent } from '@/lib/db-helpers';
import { auth } from '@/auth';
import { isPrivileged } from '@/lib/auth';
import { revalidateTag, unstable_cache } from 'next/cache';
import { parseCutsConfig, isCutsDeadlinePassed } from '@/lib/cutSelections';

const _getLeagueRulesForCuts = unstable_cache(
  async (leagueId: number) => {
    return db
      .select({ rule: rules.rule, value: rules.value })
      .from(rules)
      .where(eq(rules.leagueId, leagueId))
      .orderBy(asc(rules.year), asc(rules.rule));
  },
  ['cuts-post-rules-v1'],
  { revalidate: 60, tags: ['rules'] },
);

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

    const rows = await db.select({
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
    .where(and(eq(cuts.leagueId, leagueId), eq(cuts.year, year)));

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

    return NextResponse.json({ summary: leagueSummary, selections, lastUpdated: lastTime }, {
      headers: { 'Cache-Control': 'private, max-age=30, stale-while-revalidate=60' },
    });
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
      if (!identity || identity.length > 512 || !ALLOWED_STATUSES.has(status)) {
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

    if (!privileged) {
      const ruleRows = await _getLeagueRulesForCuts(leagueId);
      const cfg = parseCutsConfig(ruleRows);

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
    const teamRow = await db.select({ id: teams.id })
      .from(teams)
      .where(and(sql`upper(${teams.teamshort}) = ${team.trim().toUpperCase()}`, eq(teams.leagueId, leagueId)))
      .limit(1);

    if (!teamRow[0]) return NextResponse.json({ error: 'Team not found' }, { status: 400 });
    const teamId = teamRow[0].id;
    const touchActor = callerTeamshort || team.trim();

    // Delete existing cuts for this team/year, then re-insert atomically
    await db.transaction(async (tx) => {
      await tx.delete(cuts).where(and(
        eq(cuts.leagueId, leagueId),
        eq(cuts.teamId, teamId),
        eq(cuts.year, yearInt),
      ));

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
    await logSystemEvent(touchActor, team.trim(), 'CUTS_SUBMITTED', `Year ${yearInt}: ${protCount} protected, ${pullCount} pullback`, leagueId);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('[Cuts POST]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
