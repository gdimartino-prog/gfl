import { getTeamRosterWithScouting } from '@/lib/players';
import { getAllDraftPicks } from '@/lib/draftPicks';
import { getActiveInjuryPickups } from '@/lib/transactions';
import { getLeagueId } from '@/lib/getLeagueId';
import { NextResponse } from 'next/server';
import { auth } from '@/auth';

type RouteContext = {
  params: Promise<{ team: string }>;
};

export async function GET(_req: Request, { params }: RouteContext) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const resolvedParams = await params;
    const teamShort = resolvedParams.team.toUpperCase();
    if (!/^[A-Z0-9_-]{1,10}$/.test(teamShort)) {
      return NextResponse.json({ error: 'Invalid team code' }, { status: 400 });
    }

    const leagueId = await getLeagueId();
    const [teamResult, allPicks, activeInjuryPickups] = await Promise.all([
      getTeamRosterWithScouting(leagueId, teamShort),
      getAllDraftPicks(leagueId),
      getActiveInjuryPickups(leagueId),
    ]);

    const teamPlayers = teamResult.players;
    const teamNameUpper = (teamResult.teamName || '').trim().toUpperCase();
    const injuryPickups = activeInjuryPickups.filter(tx => {
      const to = (tx.toTeam || '').trim().toUpperCase();
      return to === teamShort || (teamNameUpper !== '' && to === teamNameUpper);
    }).length;

    const roster = teamPlayers
      .map(p => ({
        identity: p.identity,
        name: `${p.first} ${p.last}`.trim() || p.name,
        first: p.first,
        last: p.last,
        age: p.age?.toString() ?? '',
        offensePos: p.offense,
        defensePos: p.defense,
        specialPos: p.special,
        position: p.position,
        pos: (p.position ?? '??').toUpperCase(),
        group: p.offense ? 'OFF' : p.defense ? 'DEF' : 'SPEC',
        overall: p.overall,
        receiving: p.receiving ?? null,
        salary: p.salary ?? null,
        isIR: p.isIR,
        run: p.run,
        pass: p.pass,
        rush: p.rush,
        int: p.int,
        sack: p.sack,
        dur: p.dur,
        espnId: p.espnId ?? null,
        nflTeam: p.nflTeam ?? null,
        gflStats: p.gflStats,
      }));

    const picks = allPicks
      .filter(p => p.currentOwner?.toUpperCase() === teamShort && !p.pickedAt && !p.selectedPlayer)
      .map(p => ({
        year: p.year,
        round: p.round,
        overall: p.overall,
        originalTeam: p.originalTeam,
        currentOwner: p.currentOwner
      }))
      .sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || (a.round ?? 0) - (b.round ?? 0) || (a.overall ?? 0) - (b.overall ?? 0));

    return NextResponse.json({ roster, picks, injuryPickups }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error: unknown) {
    console.error("Roster API Error:", error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
