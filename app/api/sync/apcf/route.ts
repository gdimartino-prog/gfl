import { NextRequest, NextResponse } from 'next/server';
import { isAuthorizedCron } from '@/lib/cronAuth';
import { tokenBucket } from '@/lib/rateLimit';
import { validateApcfPayload } from '@/lib/apcfParser';
import { runApcfSyncWithPlayers } from '@/lib/apcfSync';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = tokenBucket('sync:apcf', 10, 600);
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

  try {
    const result = await runApcfSyncWithPlayers(parsed.data, {
      leagueId: 1,
      actorCoach: 'APCF Sync',
      actorTeam: 'System',
      touchId: 'apcf-sync',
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
    console.error('[api/sync/apcf] Sync failed:', msg);
    return NextResponse.json({ error: 'APCF sync failed' }, { status: 500 });
  }
}
