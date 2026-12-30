
import { db } from './db';
import { players, teams } from '@/schema';
import { eq, isNull, and, sql } from 'drizzle-orm';
import { unstable_cache } from 'next/cache';
import { normalizeGflStats } from './gflRosterStats';

export type Player = {
  id: number;
  leagueId: number;
  name: string;
  position: string | null;
  teamId?: number | null;
  touch_id?: string | null;
};

const sharedSelect = {
  id: players.id,
  name: players.name,
  first: players.first,
  last: players.last,
  age: players.age,
  position: players.position,
  offense: players.offense,
  defense: players.defense,
  special: players.special,
  identity: players.identity,
  espnId: players.espnId,
  isIR: players.isIR,
  overall: players.overall,
  runBlock: players.runBlock,
  passBlock: players.passBlock,
  rushYards: players.rushYards,
  interceptionsVal: players.interceptionsVal,
  sacksVal: players.sacksVal,
  durability: players.durability,
  teamShort: teams.teamshort,
  teamName: teams.name,
  salary: sql<string | null>`${players.scouting}->>'salary'`,
  receiving: sql<string | null>`${players.scouting}->>'receiving'`,
  runBlockScouting: sql<string | null>`${players.scouting}->>'run block'`,
  passBlockScouting: sql<string | null>`${players.scouting}->>'pass block'`,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mapRow = (p: any) => ({
  ...p,
  team: p.teamShort ?? 'FA',
  run: p.runBlock ?? p.runBlockScouting ?? '0',
  pass: p.passBlock ?? p.passBlockScouting ?? '0',
  rush: p.rushYards ?? '0',
  int: p.interceptionsVal ?? '0',
  sack: p.sacksVal ?? '0',
  dur: p.durability ?? '0',
  salary: p.salary ?? null,
  receiving: p.receiving ?? null,
});

// Lean query — no scouting column. Used by rosters, draft board, players list.
const _getPlayers = unstable_cache(async (leagueId: number) => {
  const rows = await db.select(sharedSelect)
    .from(players)
    .leftJoin(teams, eq(players.teamId, teams.id))
    .where(eq(players.leagueId, leagueId));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return rows.map(p => mapRow(p as any));
}, ['players-lean-v5'], { revalidate: 300, tags: ['players'] });

// FA-only query with scouting — filtered at DB level (~1.4MB, within unstable_cache limits).
// Scouting keys redundant with top-level fields (salary, durability) and unused by the
// FA page (years, uniform, pressure) are stripped to reduce payload size.
const FA_SCOUTING_STRIP = new Set(['years', 'salary', 'uniform', 'pressure', 'durability']);
const _getFAPlayersWithScouting = unstable_cache(
  async (leagueId: number) => {
    const rows = await db.select({ ...sharedSelect, scouting: players.scouting })
      .from(players)
      .leftJoin(teams, eq(players.teamId, teams.id))
      .where(and(eq(players.leagueId, leagueId), isNull(players.teamId)));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return rows.map((p: any) => {
      const mapped = mapRow(p);
      if (mapped.scouting && typeof mapped.scouting === 'object') {
        const trimmed: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(mapped.scouting as Record<string, unknown>)) {
          if (!FA_SCOUTING_STRIP.has(k)) trimmed[k] = v;
        }
        mapped.scouting = trimmed;
      }
      return mapped;
    });
  },
  ['players-fa-scouting-v2'],
  { revalidate: 60, tags: ['players', 'players-fa'] }
);

// Single-player lookup with scouting — one indexed row instead of the full
// table + JSONB. This is the hot path behind every player-card click
// (rosters, trade block, cuts, draft); keep it a point query.
const _getPlayerDetail = unstable_cache(
  async (leagueId: number, identityLower: string) => {
    const rows = await db.select({ ...sharedSelect, scouting: players.scouting })
      .from(players)
      .leftJoin(teams, eq(players.teamId, teams.id))
      .where(and(
        eq(players.leagueId, leagueId),
        // identities are written lowercase (buildPlayerIdentity) — plain eq
        // hits players_identity_league_idx; lower() would force a scan.
        eq(players.identity, identityLower),
      ))
      .limit(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return rows[0] ? mapRow(rows[0] as any) : null;
  },
  ['player-detail-v1'],
  { revalidate: 300, tags: ['players'] },
);

// Deliberately does NOT swallow DB errors — null means "no such player"
// (route returns 404); a DB failure must propagate so the route's catch
// returns 500 instead of a misleading Not Found.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getPlayerDetail(leagueId: number, identity: string): Promise<any | null> {
  return _getPlayerDetail(leagueId, identity.toLowerCase().trim());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getPlayers(leagueId: number): Promise<any[]> {
  try {
    return await _getPlayers(leagueId);
  } catch (err) {
    console.error('getPlayers Error:', err);
    return [];
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getFAPlayersWithScouting(leagueId: number): Promise<any[]> {
  try {
    return await _getFAPlayersWithScouting(leagueId);
  } catch (err) {
    console.error('getFAPlayersWithScouting Error:', err);
    return [];
  }
}

const _getTeamRosterWithScouting = unstable_cache(
  async (leagueId: number, teamShortUpper: string) => {
    const teamRows = await db
      .select({ id: teams.id, name: teams.name })
      .from(teams)
      .where(and(eq(teams.leagueId, leagueId), sql`upper(${teams.teamshort}) = ${teamShortUpper}`))
      .limit(1);

    const team = teamRows[0];
    if (!team) {
      return { teamName: '', players: [] };
    }

    const rows = await db
      .select({ ...sharedSelect, nflTeam: players.nflTeam, scouting: players.scouting })
      .from(players)
      .innerJoin(teams, and(eq(players.teamId, teams.id), eq(teams.leagueId, leagueId)))
      .where(and(eq(players.leagueId, leagueId), eq(players.teamId, team.id)));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped = rows.map((p: any) => {
      const { scouting, ...rest } = mapRow(p);
      return {
        ...rest,
        nflTeam: rest.nflTeam ?? null,
        gflStats: normalizeGflStats(scouting),
      };
    });

    return { teamName: team.name, players: mapped };
  },
  ['team-roster-gfl-v1'],
  { revalidate: 300, tags: ['players', 'teams'] },
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getTeamRosterWithScouting(leagueId: number, teamShort: string): Promise<{ teamName: string; players: any[] }> {
  try {
    return await _getTeamRosterWithScouting(leagueId, teamShort.toUpperCase());
  } catch (err) {
    console.error('getTeamRosterWithScouting Error:', err);
    return { teamName: '', players: [] };
  }
}

export async function getPlayerById(id: number): Promise<Player | undefined> {
  return await db.query.players.findFirst({
    where: eq(players.id, id),
  });
}

export async function createPlayer(player: Omit<Player, 'id'>, coachName: string) {
  await db.insert(players).values({
    ...player,
    touch_id: coachName,
  });
}

export async function updatePlayer(id: number, player: Partial<Omit<Player, 'id'>>, coachName: string) {
  await db.update(players).set({
    ...player,
    touch_id: coachName,
  }).where(eq(players.id, id));
}

export async function deletePlayer(id: number) {
  await db.delete(players).where(eq(players.id, id));
}
