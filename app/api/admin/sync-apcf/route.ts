import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { isPrivileged } from '@/lib/auth';
import { getLeagueId } from '@/lib/getLeagueId';
import { tokenBucket } from '@/lib/rateLimit';
import { validateApcfPayload } from '@/lib/apcfParser';
import { runApcfSyncWithPlayers } from '@/lib/apcfSync';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!(await isPrivileged())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const leagueId = await getLeagueId();
  const rl = tokenBucket(`admin-sync-apcf:${leagueId}`, 10, 600);
  if (!rl.ok) {
    return NextResponse.json(
      { error: `Rate limit exceeded. Try again in ${rl.retryAfterSec}s.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = validateApcfPayload(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const actorCoach = session.user.name || 'Commissioner';
  const actorTeam = (session.user as { team?: string }).team || session.user.id || 'Admin';
  const touchId = actorCoach.slice(0, 256);

  try {
    const result = await runApcfSyncWithPlayers(parsed.data, {
      leagueId,
      actorCoach,
      actorTeam,
      touchId,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          ...(result.schedule ? { schedule: result.schedule, standings: result.standings } : {}),
        },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[api/admin/sync-apcf] Sync failed:', msg);
    return NextResponse.json({ error: 'APCF sync failed' }, { status: 500 });
  }
}
