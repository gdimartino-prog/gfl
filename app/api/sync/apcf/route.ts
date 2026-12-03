import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';
import { isAuthorizedCron } from '@/lib/cronAuth';
import { tokenBucket } from '@/lib/rateLimit';
import { validateApcfPayload } from '@/lib/apcfParser';
import { applyApcfSync } from '@/lib/apcfSync';
import { processPlayersFile, restoreIRFlags } from '@/lib/maintenance';
import { logSystemEvent } from '@/lib/db-helpers';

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
    const leagueId = 1;
    const result = await applyApcfSync(parsed.data, leagueId);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    await logSystemEvent(
      'APCF Sync',
      'System',
      'APCF_SYNC',
      `Synced ${result.year}: schedule (${result.schedule.updated} updated, ${result.schedule.inserted} inserted, ${result.schedule.unchanged} unchanged), standings (${result.standings.synced} updated, ${result.standings.unchanged} unchanged)`,
      leagueId,
    );

    let playersSummary:
      | { synced: true; message: string; irRestored: number }
      | { synced: false; skipped: true } = { synced: false, skipped: true };

    if (parsed.data.playersCsv) {
      const playersResult = await processPlayersFile(parsed.data.playersCsv, leagueId);
      if (!playersResult.success) {
        return NextResponse.json(
          {
            error: playersResult.message,
            schedule: result.schedule,
            standings: result.standings,
          },
          { status: 400 },
        );
      }

      const irRestored = await restoreIRFlags(leagueId);
      revalidateTag('players', { expire: 0 });
      revalidateTag('trade-block', { expire: 0 });

      await logSystemEvent(
        'APCF Sync',
        'System',
        'IMPORT_PLAYERS',
        `Synced APCF players (${result.year}): ${playersResult.message}`,
        leagueId,
      );
      if (irRestored > 0) {
        await logSystemEvent(
          'APCF Sync',
          'System',
          'IR_FLAGS_RESTORED',
          `Restored isIR flag for ${irRestored} player(s) after APCF sync`,
          leagueId,
        );
      }

      playersSummary = {
        synced: true,
        message: playersResult.message,
        irRestored,
      };
    }

    return NextResponse.json({
      success: true,
      ...result,
      players: playersSummary,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[api/sync/apcf] Sync failed:', msg);
    return NextResponse.json({ error: 'APCF sync failed' }, { status: 500 });
  }
}
