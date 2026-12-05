import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { draftPicks, players, teams, rules } from '@/schema';
import { eq, and, asc, isNull, sql } from 'drizzle-orm';
import { notifyDraftPick, notifyDraftComplete, notifyDraftCutoff } from '@/lib/notify';
import { alias } from 'drizzle-orm/pg-core';
import { getDraftClockMinutes, getWarningThresholdMinutes, getDraftStartDate, computePickTimings } from '@/lib/draftClock';
import { findBestAutoPick, purgePickedPlayerFromQueues } from '@/lib/autoPickQueue';
import { logSystemEvent } from '@/lib/db-helpers';
import { getLeagueRuleValue } from '@/lib/getLeagueInfo';
import { isAuthorizedCron } from '@/lib/cronAuth';
import { revalidateTag } from 'next/cache';

export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // Get all leagues that have a draft_year configured
    const draftYearRules = await db
      .select({ leagueId: rules.leagueId, value: rules.value })
      .from(rules)
      .where(and(eq(rules.rule, 'draft_year'), isNull(rules.year)));

    const results = [];

    for (const draftYearRule of draftYearRules) {
      const leagueId = draftYearRule.leagueId;
      if (!leagueId) continue;
      if (leagueId === 2) {
        results.push({ leagueId, skipped: 'demo league' });
        continue;
      }
      const draftYear = parseInt(draftYearRule.value || '0');
      if (!draftYear) continue;
      if (draftYear > new Date().getFullYear()) {
        results.push({ leagueId, skipped: `draft_year ${draftYear} is in the future` });
        continue;
      }

      // Fast-skip checks BEFORE the heavy picks query, in parallel:
      //   1. draft_complete_<year> marker — set once when draft finishes
      //   2. draft_start_date rule — if absent, the league hasn't set up a
      //      draft, so no clock work is possible. Previously this was checked
      //      AFTER loading all picks, costing ~150ms/tick per misconfigured
      //      league (e.g. AFL with 540 picks + joins for nothing).
      const completeRuleKey = `draft_complete_${draftYear}`;
      const [completeRow, draftStartDate] = await Promise.all([
        db.select({ value: rules.value })
          .from(rules)
          .where(and(eq(rules.leagueId, leagueId), eq(rules.rule, completeRuleKey), isNull(rules.year)))
          .limit(1),
        getDraftStartDate(leagueId),
      ]);
      if (completeRow[0]?.value === '1') {
        results.push({ leagueId, skipped: 'draft already complete' });
        continue;
      }
      if (!draftStartDate) {
        results.push({ leagueId, skipped: 'draft_start_date not configured' });
        continue;
      }
      // Pre-draft window can last weeks — skip before the heavy all-picks
      // query, not after it.
      if (new Date() < draftStartDate) {
        results.push({ leagueId, skipped: 'before draft start date' });
        continue;
      }

      const originalTeams = alias(teams, 'originalTeams');
      const currentTeams = alias(teams, 'currentTeams');

      const allPicks = await db.select({
        id: draftPicks.id,
        round: draftPicks.round,
        pick: draftPicks.pick,
        draftType: draftPicks.draftType,
        currentTeamId: draftPicks.currentTeamId,
        playerId: draftPicks.playerId,
        passed: draftPicks.passed,
        selectedPlayerName: draftPicks.selectedPlayerName,
        scheduledAt: draftPicks.scheduledAt,
        pickedAt: draftPicks.pickedAt,
        warningSent: draftPicks.warningSent,
        currentOwner: currentTeams.name,
        originalTeam: originalTeams.name,
      })
      .from(draftPicks)
      .leftJoin(originalTeams, eq(draftPicks.originalTeamId, originalTeams.id))
      .leftJoin(currentTeams, eq(draftPicks.currentTeamId, currentTeams.id))
      .where(and(eq(draftPicks.leagueId, leagueId), eq(draftPicks.year, draftYear)))
      .orderBy(asc(draftPicks.pick));

      // Active pick: first pick with no player, no pickedAt, and not passed
      const activeIdx = allPicks.findIndex(p => !p.playerId && !p.pickedAt && !p.passed);
      if (activeIdx === -1) {
        // All picks are resolved (skipped or passed). Wait 24 hours since the
        // last real player selection before declaring the draft complete —
        // gives coaches time to submit late selections for open skipped picks.
        const draftStarted = allPicks.some(p => !!p.pickedAt);
        if (!draftStarted) {
          results.push({ leagueId, skipped: 'draft not started (no picks yet)' });
          continue;
        }
        const lastRealPick = allPicks
          .filter(p => !!p.playerId && !!p.pickedAt)
          .sort((a, b) => new Date(b.pickedAt!).getTime() - new Date(a.pickedAt!).getTime())[0];
        const now24 = new Date();
        const msSinceLastPick = lastRealPick?.pickedAt
          ? now24.getTime() - new Date(lastRealPick.pickedAt).getTime()
          : Infinity;
        if (msSinceLastPick <= 48 * 60 * 60 * 1000) {
          const msRemaining = 48 * 60 * 60 * 1000 - msSinceLastPick;
          const hoursRemaining = msRemaining / 3600000;
          const deadline = new Date(new Date(lastRealPick!.pickedAt!).getTime() + 48 * 60 * 60 * 1000);

          // Send countdown notifications at: initial (now), 24h, 12h, 6h, 1h left.
          const sentKey = 'draft_cutoff_sent';
          const sentRow = await db.select({ value: rules.value })
            .from(rules)
            .where(and(eq(rules.leagueId, leagueId), eq(rules.year, draftYear), eq(rules.rule, sentKey)))
            .limit(1);
          const sent = new Set((sentRow[0]?.value || '').split(',').filter(Boolean));

          // 'initial' fires unconditionally on the first tick entering the window.
          // Each subsequent key fires once hoursRemaining crosses its threshold.
          const milestones: Array<{ key: string; hoursLeft: number | null; threshold: number }> = [
            { key: 'initial', hoursLeft: null, threshold: Infinity },
            { key: '24h', hoursLeft: 24, threshold: 24 },
            { key: '12h', hoursLeft: 12, threshold: 12 },
            { key: '6h', hoursLeft: 6, threshold: 6 },
            { key: '1h', hoursLeft: 1, threshold: 1 },
          ];

          // Fast-exit once all milestones are sent — avoids a DB write on every tick.
          if (sent.size >= milestones.length) {
            results.push({ leagueId, action: 'none', waitingForClose: true, hoursRemaining: hoursRemaining.toFixed(1) });
            continue;
          }

          let firedMilestone: string | null = null;
          for (const m of milestones) {
            if (sent.has(m.key)) continue;
            if (m.threshold === Infinity || hoursRemaining <= m.threshold) {
              sent.add(m.key);
              try {
                await notifyDraftCutoff({ hoursLeft: m.hoursLeft, deadline, leagueId, draftYear });
              } catch (e) {
                console.error(`[cron/draft] notifyDraftCutoff(${m.key}) failed:`, e instanceof Error ? e.message : String(e));
              }
              // year: draftYear is required — the unique constraint is on (leagueId, year, rule)
              // and NULL year values do not conflict in Postgres, so omitting year would silently
              // allow duplicate rows instead of upserting.
              await db.insert(rules)
                .values({ leagueId, year: draftYear, rule: sentKey, value: [...sent].join(','), desc: 'draft cutoff milestones sent', touch_id: 'cron-draft-cutoff' })
                .onConflictDoUpdate({
                  target: [rules.leagueId, rules.year, rules.rule],
                  set: { value: [...sent].join(','), touch_id: 'cron-draft-cutoff' },
                });
              firedMilestone = m.key;
              break;
            }
          }

          results.push({ leagueId, action: firedMilestone ? `cutoff_notify_${firedMilestone}` : 'none', waitingForClose: true, hoursRemaining: hoursRemaining.toFixed(1) });
          continue;
        }
        // 48h have passed since the last real pick — mark the draft complete.
        await db.insert(rules)
          .values({
            leagueId,
            rule: completeRuleKey,
            value: '1',
            desc: `Draft year ${draftYear} marked complete by cron at ${now24.toISOString()}`,
          })
          .onConflictDoNothing();
        try {
          await notifyDraftComplete({ leagueId, draftYear, totalPicks: allPicks.length });
        } catch (e) {
          console.error('[cron/draft] notifyDraftComplete failed (rule still written, will not re-fire):', e);
        }
        results.push({ leagueId, action: 'draft_complete', totalPicks: allPicks.length });
        continue;
      }

      const activePick = allPicks[activeIdx];

      // draftStartDate already validated (non-null, in the past) above.
      const now = new Date();

      // If the pick has a scheduled start time that hasn't arrived yet, skip
      if (activePick.scheduledAt && new Date(activePick.scheduledAt) > now) {
        results.push({ leagueId, skipped: 'pick not yet scheduled', scheduledAt: activePick.scheduledAt });
        continue;
      }

      // FAST PATH: most ticks fire no action. computePickTimings + strikes
      // computation runs over all draft picks (~450 rows for GFL) and
      // dominates per-tick CPU. We can safely skip both when:
      //   1. We can determine cheaply that no warning/expiration will fire
      //      this tick (deadline far enough away, warningSent state ok)
      //   2. The active pick hasn't changed since last tick — meaning no
      //      strike state has changed and the 3-strike check we did on the
      //      last transition is still valid
      // Scan backwards from the active pick to find the nearest resolved pick
      // (one with pickedAt set). Cascade-passed picks have pickedAt=null and
      // must be skipped over — the cheap deadline estimate will be slightly
      // optimistic in those cases, but that only affects the fast-path guard,
      // not the authoritative computePickTimings result used for actual expiry.
      let prevPick = activeIdx > 0 ? allPicks[activeIdx - 1] : null;
      let scanIdx = activeIdx - 1;
      while (prevPick && !prevPick.pickedAt && scanIdx > 0) {
        scanIdx--;
        prevPick = allPicks[scanIdx];
      }
      const rawClockStart = prevPick?.pickedAt
        ? new Date(prevPick.pickedAt)
        : activePick.scheduledAt ? new Date(activePick.scheduledAt) : null;
      if (!rawClockStart) {
        results.push({ leagueId, skipped: 'no clock start time' });
        continue;
      }
      const cheapClockStart = rawClockStart < draftStartDate ? draftStartDate : rawClockStart;
      const cheapClockMinutes = await getDraftClockMinutes(leagueId, activePick.round);
      const cheapWarningMinutes = getWarningThresholdMinutes(cheapClockMinutes);
      const cheapDeadlineMs = cheapClockStart.getTime() + cheapClockMinutes * 60 * 1000;
      const cheapDiffMs = cheapDeadlineMs - now.getTime();
      const cheapDiffMinutes = cheapDiffMs / 60000;

      // Track the last active pick id we ran the full path on, per draft year
      const lastIdRuleKey = `cron_last_active_pick_${draftYear}`;
      const lastIdRow = await db
        .select({ id: rules.id, value: rules.value })
        .from(rules)
        .where(and(eq(rules.leagueId, leagueId), eq(rules.rule, lastIdRuleKey), isNull(rules.year)))
        .limit(1);
      const lastSeenPickId = lastIdRow[0]?.value ? parseInt(lastIdRow[0].value) : null;
      const activePickTransition = lastSeenPickId !== activePick.id;

      const AUTO_PICK_DELAY_MS = 30 * 60 * 1000;
      const cheapElapsedMs = now.getTime() - cheapClockStart.getTime();
      const wontExpireThisTick = cheapDiffMs > 0;
      // The cheap deadline uses prevPick.pickedAt directly, which can be a few
      // minutes off when prevPick was selected late (the accurate deadline math
      // would use prevPick's own deadline as clockStart). A 30-minute buffer
      // over the warning threshold means we only fast-path when the deadline
      // is clearly far away — preserving correctness around late picks at the
      // cost of running the full path for the last ~30 min before warning.
      const wontWarnThisTick = activePick.warningSent || cheapDiffMinutes > cheapWarningMinutes + 30;
      // Auto-pick fires after 30 min on the clock — must not fast-path once that window opens.
      const autoPickWindowClosed = cheapElapsedMs < AUTO_PICK_DELAY_MS;

      if (wontExpireThisTick && wontWarnThisTick && !activePickTransition && autoPickWindowClosed) {
        results.push({ leagueId, action: 'none', minutesRemaining: cheapDiffMinutes.toFixed(1), fast: true });
        continue;
      }

      // FULL PATH: persist the active pick id on each transition so subsequent
      // ticks on the same pick can take the fast path above.
      if (activePickTransition) {
        if (lastIdRow[0]) {
          await db.update(rules).set({ value: String(activePick.id) }).where(eq(rules.id, lastIdRow[0].id));
        } else {
          await db.insert(rules).values({ leagueId, rule: lastIdRuleKey, value: String(activePick.id) });
        }
      }

      const timings = await computePickTimings(
        allPicks.map(p => ({
          id: p.id, round: p.round, pick: p.pick,
          scheduledAt: p.scheduledAt ? new Date(p.scheduledAt) : null,
          pickedAt: p.pickedAt ? new Date(p.pickedAt) : null,
          passed: p.passed,
          selectedPlayerName: p.selectedPlayerName,
        })),
        leagueId,
        draftStartDate,
      );
      const activeTiming = timings.get(activePick.id);
      if (!activeTiming) {
        results.push({ leagueId, skipped: 'no clock start time' });
        continue;
      }
      const clockMinutes = await getDraftClockMinutes(leagueId, activePick.round);
      const warningMinutes = getWarningThresholdMinutes(clockMinutes);
      const expiryTime = activeTiming.deadline;
      const diffMs = expiryTime.getTime() - now.getTime();
      const diffMinutes = diffMs / (1000 * 60);

      const recentPicks = allPicks
        .slice(Math.max(0, activeIdx - 5), activeIdx)
        .reverse()
        .map(p => ({ round: p.round, pick: p.pick, player: p.selectedPlayerName || 'Skipped', owner: p.currentOwner || '' }));

      // Pre-compute strikes per team for this draft year — used for both the
      // active team's 3-strike check AND each on-deck team's heads-up in the
      // notification (so coaches see "⚠ 3 strikes — auto-skip when up" next
      // to a team about to be force-skipped).
      const strikesByTeamId = new Map<number, number>();
      for (const p of allPicks) {
        if (p.currentTeamId == null) continue;
        // 'SKIPPED (Time Expired)' and wasLate selections count as strikes.
        // 'SKIPPED (3-strike rule)' also counts: once the cron auto-skipped a
        // team, that's evidence they had 3 strikes — clock recomputations from
        // later fixes shouldn't retroactively erase that history.
        const isSkippedRow = p.selectedPlayerName === 'SKIPPED (Time Expired)';
        const isThreeStrikeRow = p.selectedPlayerName === 'SKIPPED (3-strike rule)';
        const wasLate = timings.get(p.id)?.wasLate ?? false;
        if (isSkippedRow || isThreeStrikeRow || wasLate) {
          strikesByTeamId.set(p.currentTeamId, Math.min(3, (strikesByTeamId.get(p.currentTeamId) ?? 0) + 1));
        }
      }

      const onDeck = allPicks
        .filter(p => p.pick > activePick.pick && !p.playerId && !p.passed && !(typeof p.selectedPlayerName === 'string' && p.selectedPlayerName.startsWith('SKIPPED')))
        .slice(0, 3)
        .map(p => ({
          round: p.round,
          pick: p.pick,
          owner: p.currentOwner || '',
          originalOwner: p.originalTeam || '',
          strikes: p.currentTeamId != null ? (strikesByTeamId.get(p.currentTeamId) ?? 0) : 0,
        }));

      // Picks that are open for a late selection: auto-skipped picks AND
      // voluntary passes (passed=true) that haven't been filled yet. A team
      // with any open pick is auto-skipped on their next turn until they fill
      // it via a late selection. Surfaced in every notification so coaches
      // see open opportunities.
      const skippedOpen = allPicks
        .filter(p => !p.playerId && (
          (typeof p.selectedPlayerName === 'string' && p.selectedPlayerName.startsWith('SKIPPED')) ||
          p.passed
        ))
        .map(p => ({
          round: p.round,
          pick: p.pick,
          owner: p.currentOwner || '',
          skippedAt: p.pickedAt ? new Date(p.pickedAt) : null,
        }));

      // AUTO-PICK: fires 30 min after the pick becomes active, overrides
      // strikes (per league rule). Walk the team's ranked queue and take
      // the first player who is still a free agent.
      const elapsedMs = activeTiming.clockStart
        ? now.getTime() - activeTiming.clockStart.getTime()
        : 0;
      if (activePick.currentTeamId != null && elapsedMs >= AUTO_PICK_DELAY_MS) {
        const activeDraftType = activePick.draftType ?? 'free_agent';

        // Roster limit check runs before findBestAutoPick to avoid a wasted queue query
        const [rosterLimitValue, rosterCounts] = await Promise.all([
          getLeagueRuleValue(leagueId, 'limit_roster'),
          db.select({
            total: sql<number>`cast(count(*) as int)`,
            ir: sql<number>`cast(sum(case when ${players.isIR} = true then 1 else 0 end) as int)`,
          }).from(players)
            .where(and(eq(players.leagueId, leagueId), eq(players.teamId, activePick.currentTeamId))),
        ]);
        const rosterLimit = parseInt(rosterLimitValue ?? '') || 53;
        const activeCount = Number(rosterCounts[0]?.total ?? 0) - Number(rosterCounts[0]?.ir ?? 0);

        if (activeCount >= rosterLimit) {
          results.push({ leagueId, action: 'auto_pick_skipped_roster_full', pick: activePick.pick });
          continue;
        }

        const best = await findBestAutoPick(leagueId, activePick.currentTeamId, draftYear, activeDraftType);
        if (best) {
          // Step 1: mark the pick done
          await db.update(draftPicks)
            .set({ playerId: best.playerId, selectedPlayerName: best.playerName, pickedAt: now, touch_id: 'cron-auto-pick' })
            .where(eq(draftPicks.id, activePick.id));

          // Step 2: assign player + purge queues in parallel (both safe after step 1)
          await Promise.all([
            db.update(players)
              .set({ teamId: activePick.currentTeamId, touch_id: 'cron-auto-pick' })
              .where(and(eq(players.id, best.playerId), eq(players.leagueId, leagueId))),
            purgePickedPlayerFromQueues(leagueId, best.playerId, draftYear, activeDraftType),
          ]);

          // Step 3: cache busting, audit, and notification in parallel
          await Promise.all([
            revalidateTag('draft-picks', 'max'),
            revalidateTag('players', 'max'),
            logSystemEvent('cron-auto-pick', activePick.currentOwner || '', 'DRAFT_PICK',
              `AUTO-PICK R${activePick.round} #${activePick.pick}: ${best.playerName}`, leagueId),
            notifyDraftPick({
              round: activePick.round,
              overallPick: activePick.pick,
              currentOwner: activePick.currentOwner || '',
              originalOwner: activePick.originalTeam || '',
              playerName: best.playerName,
              timeTakenMs: elapsedMs,
              recentPicks, onDeck, skippedOpen,
              type: 'PICK',
              leagueId,
            }),
          ]);

          results.push({ leagueId, action: 'auto_pick', pick: activePick.pick, player: best.playerName });
          continue;
        }
      }

      // 3-strike rule: if this team has had time expire 3+ times earlier in
      // this draft year (auto-skip OR late submission), immediately skip
      // without waiting for the clock. Subtract 1 if the active pick itself
      // was already counted (e.g. mid-pick state shouldn't count itself).
      const activeIsCountedAsStrike = activePick.currentTeamId != null && (() => {
        const isSkippedRow = activePick.selectedPlayerName === 'SKIPPED (Time Expired)';
        const isThreeStrikeRow = activePick.selectedPlayerName === 'SKIPPED (3-strike rule)';
        const wasLate = timings.get(activePick.id)?.wasLate ?? false;
        return isSkippedRow || isThreeStrikeRow || wasLate;
      })();
      const teamStrikes = activePick.currentTeamId == null
        ? 0
        : (strikesByTeamId.get(activePick.currentTeamId) ?? 0) - (activeIsCountedAsStrike ? 1 : 0);

      if (teamStrikes >= 3) {
        await db.update(draftPicks)
          .set({ selectedPlayerName: 'SKIPPED (3-strike rule)', pickedAt: now, touch_id: 'cron-3strike' })
          .where(eq(draftPicks.id, activePick.id));
        revalidateTag('draft-picks', 'max');

        await notifyDraftPick({
          round: activePick.round,
          overallPick: activePick.pick,
          currentOwner: activePick.currentOwner || '',
          originalOwner: activePick.originalTeam || '',
          recentPicks, onDeck, skippedOpen,
          type: 'EXPIRATION',
          leagueId,
        });

        results.push({ leagueId, action: 'auto_skip_3strike', pick: activePick.pick, strikes: teamStrikes });
        continue;
      }

      // Open-pick rule: if this team still has an unfilled *expired* skipped pick
      // from a prior round, immediately skip their current turn until they submit
      // a late selection. Voluntary passes do NOT block — only SKIPPED (expired)
      // picks do, since passed picks represent a deliberate "done" decision.
      // Only block if the unfilled expired pick is from the immediately prior
      // round. Old expired picks (2+ rounds back) should not indefinitely block
      // a team from drafting in later rounds.
      const teamHasOpenSkip = allPicks.some(p =>
        p.currentOwner === activePick.currentOwner &&
        !p.playerId &&
        p.selectedPlayerName === 'SKIPPED (Time Expired)' &&
        p.round === activePick.round - 1
      );
      if (teamHasOpenSkip) {
        await db.update(draftPicks)
          .set({ selectedPlayerName: 'SKIPPED (open pick pending)', pickedAt: now, touch_id: 'cron-open-pick' })
          .where(eq(draftPicks.id, activePick.id));

        await notifyDraftPick({
          round: activePick.round,
          overallPick: activePick.pick,
          currentOwner: activePick.currentOwner || '',
          originalOwner: activePick.originalTeam || '',
          recentPicks, onDeck, skippedOpen,
          type: 'EXPIRATION',
          leagueId,
        });

        results.push({ leagueId, action: 'auto_skip_open_pick', pick: activePick.pick });
        continue;
      }

      if (diffMs <= 0) {
        // Use the actual deadline as pickedAt (not "now") so the display and
        // downstream-clock math both reflect when the pick truly expired,
        // not when the cron happened to tick.
        await db.update(draftPicks)
          .set({ selectedPlayerName: 'SKIPPED (Time Expired)', pickedAt: expiryTime, touch_id: 'cron-auto-skip' })
          .where(eq(draftPicks.id, activePick.id));

        await notifyDraftPick({
          round: activePick.round,
          overallPick: activePick.pick,
          currentOwner: activePick.currentOwner || '',
          originalOwner: activePick.originalTeam || '',
          recentPicks, onDeck, skippedOpen,
          type: 'EXPIRATION',
          leagueId,
        });

        results.push({ leagueId, action: 'expired', pick: activePick.pick });
        continue;
      }

      if (diffMinutes <= warningMinutes && !activePick.warningSent) {
        // Send notification FIRST; only flip the flag if it succeeds so a
        // transient SMTP/WhatsApp failure can retry on the next tick instead
        // of being silently lost.
        try {
          await notifyDraftPick({
            round: activePick.round,
            overallPick: activePick.pick,
            currentOwner: activePick.currentOwner || '',
            originalOwner: activePick.originalTeam || '',
            recentPicks, onDeck, skippedOpen,
            type: 'WARNING',
            leagueId,
          });
          await db.update(draftPicks)
            .set({ warningSent: true })
            .where(eq(draftPicks.id, activePick.id));
          results.push({ leagueId, action: 'warning', pick: activePick.pick, minutesRemaining: diffMinutes.toFixed(1) });
        } catch (e) {
          console.error('[cron/draft] warning notify failed, leaving warning_sent=false to retry:', e);
          results.push({ leagueId, action: 'warning_failed', pick: activePick.pick, error: String(e) });
        }
        continue;
      }

      results.push({ leagueId, action: 'none', minutesRemaining: diffMinutes.toFixed(1) });
    }

    return NextResponse.json({ results });
  } catch (error: unknown) {
    console.error('Draft cron error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
