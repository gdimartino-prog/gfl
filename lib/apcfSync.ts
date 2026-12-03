import { db } from './db';
import { schedule, standings, teams } from '@/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { revalidateTag } from 'next/cache';
import type { ApcfSyncPayload } from './apcfParser';
import { processPlayersFile, restoreIRFlags } from './maintenance';
import { logSystemEvent } from './db-helpers';

const REGULAR_WEEKS = Array.from({ length: 18 }, (_, i) => String(i + 1));

interface TeamLookupRow {
  id: number;
  name: string;
  teamshort: string | null;
  coach: string | null;
  status: string | null;
}

function buildTeamResolver(allTeams: TeamLookupRow[]) {
  // Prefer active teams over inactive/legacy rows when names overlap.
  const sorted = [...allTeams].sort((a, b) => {
    const aActive = a.status === 'active' ? 0 : 1;
    const bActive = b.status === 'active' ? 0 : 1;
    return aActive - bActive;
  });

  const byName = new Map<string, TeamLookupRow>();
  const byShort = new Map<string, TeamLookupRow>();
  for (const t of sorted) {
    const nameKey = t.name.trim().toLowerCase();
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, t);
    const shortKey = t.teamshort?.trim().toLowerCase();
    if (shortKey && !byShort.has(shortKey)) byShort.set(shortKey, t);
  }

  return (rawName: string): TeamLookupRow | undefined => {
    const key = rawName.trim().toLowerCase();
    return byName.get(key) ?? byShort.get(key);
  };
}

export async function applyApcfSync(payload: ApcfSyncPayload, leagueId = 1, touchId = 'apcf-sync') {
  const allTeams = await db
    .select({
      id: teams.id,
      name: teams.name,
      teamshort: teams.teamshort,
      coach: teams.coach,
      status: teams.status,
    })
    .from(teams)
    .where(eq(teams.leagueId, leagueId));

  const resolveTeam = buildTeamResolver(allTeams);
  const unmatched = new Set<string>();

  const resolvedGames = payload.games.map(g => {
    const road = resolveTeam(g.roadTeam);
    const home = resolveTeam(g.homeTeam);
    if (!road) unmatched.add(g.roadTeam);
    if (!home) unmatched.add(g.homeTeam);
    return { game: g, road, home };
  });

  const resolvedStandings = payload.standings.map(s => {
    const team = resolveTeam(s.team);
    if (!team) unmatched.add(s.team);
    return { standing: s, team };
  });

  if (unmatched.size > 0) {
    return {
      ok: false as const,
      error: `Unmatched team(s): ${Array.from(unmatched).join(', ')}`,
    };
  }

  const seenStandingTeamIds = new Set<number>();
  for (const { standing, team } of resolvedStandings) {
    if (seenStandingTeamIds.has(team!.id)) {
      return {
        ok: false as const,
        error: `Duplicate team in standings: ${standing.team}`,
      };
    }
    seenStandingTeamIds.add(team!.id);
  }

  const seenGameKeys = new Set<string>();
  for (const { game, road, home } of resolvedGames) {
    if (road!.id === home!.id) {
      return {
        ok: false as const,
        error: `Game has identical road and home team: Week ${game.week} ${game.roadTeam} @ ${game.homeTeam}`,
      };
    }
    const key = `${game.week}|${home!.id}|${road!.id}`;
    if (seenGameKeys.has(key)) {
      return {
        ok: false as const,
        error: `Duplicate game in payload: Week ${game.week} ${game.roadTeam} @ ${game.homeTeam}`,
      };
    }
    seenGameKeys.add(key);
  }

  const now = new Date();
  let updatedCount = 0;
  let insertedCount = 0;
  let unchangedCount = 0;
  let standingsUpdatedCount = 0;
  let standingsUnchangedCount = 0;

  await db.transaction(async (tx) => {
    const existingGames = await tx
      .select({
        id: schedule.id,
        week: schedule.week,
        homeTeamId: schedule.homeTeamId,
        awayTeamId: schedule.awayTeamId,
        home_score: schedule.home_score,
        away_score: schedule.away_score,
      })
      .from(schedule)
      .where(
        and(
          eq(schedule.leagueId, leagueId),
          eq(schedule.year, payload.year),
          inArray(schedule.week, REGULAR_WEEKS),
        ),
      );

    const gameKey = (week: string, homeId: number, awayId: number) => `${week}|${homeId}|${awayId}`;
    const existingByKey = new Map(
      existingGames.map(g => [gameKey(g.week, g.homeTeamId, g.awayTeamId), g]),
    );

    const updates: { id: number; homeScore: number | null; awayScore: number | null }[] = [];
    const inserts: (typeof schedule.$inferInsert)[] = [];

    for (const { game, road, home } of resolvedGames) {
      const weekStr = String(game.week);
      const key = gameKey(weekStr, home!.id, road!.id);
      const existing = existingByKey.get(key);

      if (existing) {
        if (existing.home_score !== game.homeScore || existing.away_score !== game.roadScore) {
          updates.push({
            id: existing.id,
            homeScore: game.homeScore,
            awayScore: game.roadScore,
          });
        } else {
          unchangedCount += 1;
        }
      } else {
        existingByKey.set(key, {
          id: -1,
          week: weekStr,
          homeTeamId: home!.id,
          awayTeamId: road!.id,
          home_score: game.homeScore,
          away_score: game.roadScore,
        });
        inserts.push({
          leagueId,
          year: payload.year,
          week: weekStr,
          homeTeamId: home!.id,
          awayTeamId: road!.id,
          home_score: game.homeScore,
          away_score: game.roadScore,
          is_bye: false,
          touch_id: touchId,
          touch_dt: now,
        });
      }
    }

    if (inserts.length > 0) {
      await tx.insert(schedule).values(inserts);
    }

    if (updates.length > 0) {
      const values = sql.join(
        updates.map(
          u => sql`(${u.id}::int, ${u.homeScore}::int, ${u.awayScore}::int)`,
        ),
        sql`, `,
      );
      await tx.execute(sql`
        UPDATE ${schedule} AS s
        SET home_score = v.home_score,
            away_score = v.away_score,
            touch_id = ${touchId},
            touch_dt = ${now.toISOString()}::timestamp
        FROM (VALUES ${values}) AS v(id, home_score, away_score)
        WHERE s.id = v.id AND s.league_id = ${leagueId}
      `);
    }

    updatedCount = updates.length;
    insertedCount = inserts.length;

    const existingStandings = await tx
      .select({
        teamId: standings.teamId,
        wins: standings.wins,
        losses: standings.losses,
        ties: standings.ties,
        division: standings.division,
        offPts: standings.offPts,
        defPts: standings.defPts,
        coachName: standings.coachName,
      })
      .from(standings)
      .where(and(eq(standings.leagueId, leagueId), eq(standings.year, payload.year)));

    const existingStandingByTeam = new Map(existingStandings.map(s => [s.teamId, s]));

    const standingsValues = resolvedStandings.map(({ standing, team }) => ({
      leagueId,
      teamId: team!.id,
      year: payload.year,
      wins: standing.wins,
      losses: standing.losses,
      ties: standing.ties,
      division: standing.division,
      offPts: standing.offPts,
      defPts: standing.defPts,
      coachName: team!.coach ?? null,
      touch_id: touchId,
      touch_dt: now,
    }));

    const changedStandings = standingsValues.filter(v => {
      const prev = existingStandingByTeam.get(v.teamId);
      if (!prev) return true;
      return (
        prev.wins !== v.wins ||
        prev.losses !== v.losses ||
        prev.ties !== v.ties ||
        prev.division !== v.division ||
        prev.offPts !== v.offPts ||
        prev.defPts !== v.defPts ||
        prev.coachName !== v.coachName
      );
    });

    standingsUpdatedCount = changedStandings.length;
    standingsUnchangedCount = standingsValues.length - changedStandings.length;

    if (changedStandings.length > 0) {
      await tx
        .insert(standings)
        .values(changedStandings)
        .onConflictDoUpdate({
          target: [standings.leagueId, standings.teamId, standings.year],
          set: {
            wins: sql`excluded.wins`,
            losses: sql`excluded.losses`,
            ties: sql`excluded.ties`,
            division: sql`excluded.division`,
            offPts: sql`excluded.off_pts`,
            defPts: sql`excluded.def_pts`,
            coachName: sql`excluded.coach_name`,
            touch_id: sql`excluded.touch_id`,
            touch_dt: sql`excluded.touch_dt`,
          },
        });
    }
  });

  if (updatedCount > 0 || insertedCount > 0) {
    revalidateTag('schedule', { expire: 0 });
  }
  if (standingsUpdatedCount > 0) {
    revalidateTag('standings', { expire: 0 });
    revalidateTag('history', { expire: 0 });
  }

  return {
    ok: true as const,
    year: payload.year,
    schedule: {
      updated: updatedCount,
      inserted: insertedCount,
      unchanged: unchangedCount,
      total: payload.games.length,
    },
    standings: {
      synced: standingsUpdatedCount,
      unchanged: standingsUnchangedCount,
      total: resolvedStandings.length,
    },
  };
}

export interface RunApcfSyncOptions {
  leagueId: number;
  actorCoach: string;
  actorTeam: string;
  touchId?: string;
}

export async function runApcfSyncWithPlayers(
  payload: ApcfSyncPayload,
  opts: RunApcfSyncOptions,
) {
  const result = await applyApcfSync(payload, opts.leagueId, opts.touchId ?? 'apcf-sync');
  if (!result.ok) {
    return { ok: false as const, error: result.error };
  }

  await logSystemEvent(
    opts.actorCoach,
    opts.actorTeam,
    'APCF_SYNC',
    `Synced ${result.year}: schedule (${result.schedule.updated} updated, ${result.schedule.inserted} inserted, ${result.schedule.unchanged} unchanged), standings (${result.standings.synced} updated, ${result.standings.unchanged} unchanged)`,
    opts.leagueId,
  );

  let playersSummary:
    | { synced: true; message: string; irRestored: number }
    | { synced: false; skipped: true } = { synced: false, skipped: true };

  if (payload.playersCsv) {
    const playersResult = await processPlayersFile(payload.playersCsv, opts.leagueId);
    if (!playersResult.success) {
      return {
        ok: false as const,
        error: playersResult.message,
        schedule: result.schedule,
        standings: result.standings,
      };
    }

    const irRestored = await restoreIRFlags(opts.leagueId);
    revalidateTag('players', { expire: 0 });
    revalidateTag('trade-block', { expire: 0 });

    await logSystemEvent(
      opts.actorCoach,
      opts.actorTeam,
      'IMPORT_PLAYERS',
      `Synced APCF players (${result.year}): ${playersResult.message}`,
      opts.leagueId,
    );
    if (irRestored > 0) {
      await logSystemEvent(
        opts.actorCoach,
        opts.actorTeam,
        'IR_FLAGS_RESTORED',
        `Restored isIR flag for ${irRestored} player(s) after APCF sync`,
        opts.leagueId,
      );
    }

    playersSummary = {
      synced: true,
      message: playersResult.message,
      irRestored,
    };
  }

  return {
    ...result,
    players: playersSummary,
  };
}
