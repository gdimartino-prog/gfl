import { buildPlayerIdentity } from './playerUtils';
import { parseFaDeadline } from './pickupRules';

export type CutStatus = 'protected' | 'pullback' | 'cut';
export type CutStatusFilter = 'all' | CutStatus;

export interface CutsConfig {
  cutsYear: string;
  protectedLimit: number;
  pullbackLimit: number;
  cutsDueDate: string;
}

export interface OrphanedCutEntry {
  id: string;
  status: CutStatus;
  name: string;
}

export interface CutRosterPlayer {
  identity?: string | null;
  name?: string | null;
  first?: string | null;
  last?: string | null;
  age?: number | string | null;
  offense?: string | null;
  defense?: string | null;
  special?: string | null;
  offensePos?: string | null;
  defensePos?: string | null;
  specialPos?: string | null;
}

export interface InjuryPickupTxRow {
  type?: string | null;
  date?: Date | string | null;
  toTeam?: string | null;
  description?: string | null;
  season?: number | null;
}

export interface CutLockOptions {
  lockedIdentities?: Set<string> | null;
  allowLockedOverrides?: boolean;
}

export const CUT_STATUS_SORT_RANK: Record<CutStatus, number> = {
  protected: 0,
  pullback: 1,
  cut: 2,
};

/**
 * Normalizes any persisted or user-supplied cut status string into one of
 * 'protected' | 'pullback' | 'cut' (defaulting to 'cut').
 */
export function normalizeCutStatus(raw: string | null | undefined): CutStatus {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'protected') return 'protected';
  if (s === 'pullback') return 'pullback';
  return 'cut';
}

/**
 * Computes the canonical lowercase cut identity string (`first|last|age|off|def|spec`)
 * across both `/api/rosters/[team]` (`offensePos/defensePos/specialPos`) and
 * `/api/nfl-stats` (`offense/defense/special`) shapes.
 */
export function getCutPlayerIdentity(p: CutRosterPlayer): string {
  const first = p.first ?? '';
  const last = p.last ?? '';
  if (first.trim() || last.trim()) {
    return buildPlayerIdentity({
      first,
      last,
      age: p.age ?? null,
      offense: p.offense ?? p.offensePos ?? null,
      defense: p.defense ?? p.defensePos ?? null,
      special: p.special ?? p.specialPos ?? null,
    });
  }
  return (p.identity ?? '').trim().toLowerCase();
}

/**
 * Builds an age-independent partial key (`first|last|off|def|spec`) for matching
 * saved cut rows across offseason age increments.
 */
export function getCutPartialKey(
  first?: string | null,
  last?: string | null,
  offense?: string | null,
  defense?: string | null,
  special?: string | null,
): string {
  return [first, last, offense, defense, special]
    .map((v) => String(v || '').trim().toLowerCase())
    .join('|');
}

/**
 * Parses league `rules` rows into cut configuration limits, season year, and due date.
 */
export function parseCutsConfig(
  rulesArr: Array<{ setting?: string; rule?: string; value?: string | number | null }>,
): CutsConfig {
  let protectedLimit = 30;
  let pullbackLimit = 8;
  let cutsYear = '';
  let draftYear = '';
  let cutsDueDate = '';

  if (Array.isArray(rulesArr)) {
    for (const r of rulesArr) {
      const key = (r.setting ?? r.rule ?? '').trim();
      const val = r.value != null ? String(r.value).trim() : '';
      if (key === 'limit_protected' || key === 'protected') {
        const n = parseInt(val, 10);
        if (Number.isFinite(n) && n > 0) protectedLimit = n;
      } else if (key === 'limit_pullback' || key === 'pullback') {
        const n = parseInt(val, 10);
        if (Number.isFinite(n) && n > 0) pullbackLimit = n;
      } else if (key === 'cuts_year') {
        if (val) cutsYear = val;
      } else if (key === 'draft_year') {
        if (val) draftYear = val;
      } else if (key === 'cuts_due_date') {
        if (val) cutsDueDate = val;
      }
    }
  }

  return {
    cutsYear: cutsYear || draftYear,
    protectedLimit,
    pullbackLimit,
    cutsDueDate,
  };
}

/**
 * Returns true if `cutsDueDate` is a valid timestamp strictly earlier than `nowMs`.
 */
export function isCutsDeadlinePassed(cutsDueDate: string, nowMs = Date.now()): boolean {
  const trimmed = (cutsDueDate || '').trim();
  if (!trimmed) return false;
  const ms = new Date(trimmed).getTime();
  if (Number.isNaN(ms)) return false;
  return nowMs > ms;
}

/**
 * Extracts the picked-up player's normalized lowercase name from an `INJURY PICKUP`
 * transaction description (e.g. `"S - Dadr Taylor-Demerson for injury to S - Brian Branch ..."`).
 */
export function extractInjuryPickupPlayerName(description?: string | null): string {
  const raw = String(description ?? '').trim();
  if (!raw) return '';
  const match = raw.match(/^(?:[A-Z0-9/-]+\s*-\s*)?(.+?)\s+for\s+injury\s+to\b/i);
  if (match && match[1]) {
    return match[1].replace(/\s+/g, ' ').trim().toLowerCase();
  }
  return normalizeDraftPlayerName(raw);
}

/**
 * Returns a player's normalized lowercase `"first last"` string for matching
 * against pickup transaction descriptions.
 */
export function getCutPlayerNormalizedName(p: CutRosterPlayer): string {
  const firstLast = `${p.first ?? ''} ${p.last ?? ''}`.replace(/\s+/g, ' ').trim();
  if (firstLast) return firstLast.toLowerCase();
  const fullName = String(p.name ?? '').replace(/\s+/g, ' ').trim();
  if (fullName) return fullName.toLowerCase();
  const parts = String(p.identity ?? '').split('|');
  return `${parts[0] ?? ''} ${parts[1] ?? ''}`.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Finds normalized player names picked up as `INJURY PICKUP` strictly after
 * `faDeadlineRaw` for the given team in `seasonYear` (unless superseded by a
 * later permanent `ADD` transaction for that player to the same team).
 */
export function findPostDeadlineInjuryPickupNames({
  transactions,
  teamIdentifiers,
  faDeadlineRaw,
  seasonYear,
}: {
  transactions: InjuryPickupTxRow[];
  teamIdentifiers: Array<string | null | undefined>;
  faDeadlineRaw?: string | null;
  seasonYear?: number | string | null;
}): Set<string> {
  const deadline = parseFaDeadline(faDeadlineRaw);
  if (!deadline) return new Set();

  const teamSet = new Set(
    teamIdentifiers
      .map((t) => String(t ?? '').trim().toUpperCase())
      .filter(Boolean),
  );
  if (teamSet.size === 0) return new Set();

  const parsedSeason =
    seasonYear !== undefined && seasonYear !== null && String(seasonYear).trim() !== ''
      ? parseInt(String(seasonYear), 10)
      : NaN;
  const targetSeason = Number.isFinite(parsedSeason) ? parsedSeason : null;
  const deadlineMs = deadline.getTime();

  const latestInjuryMs = new Map<string, number>();
  const latestAddMs = new Map<string, number>();

  for (const tx of transactions) {
    const typeUpper = String(tx.type ?? '').trim().toUpperCase();
    if (typeUpper !== 'INJURY PICKUP' && typeUpper !== 'ADD') continue;

    const toTeamUpper = String(tx.toTeam ?? '').trim().toUpperCase();
    if (!toTeamUpper || !teamSet.has(toTeamUpper)) continue;

    if (targetSeason !== null && tx.season != null && tx.season !== targetSeason) {
      continue;
    }

    const txMs =
      tx.date instanceof Date
        ? tx.date.getTime()
        : tx.date
          ? Date.parse(String(tx.date))
          : NaN;
    if (!Number.isFinite(txMs) || txMs <= deadlineMs) continue;

    const playerName =
      typeUpper === 'INJURY PICKUP'
        ? extractInjuryPickupPlayerName(tx.description)
        : normalizeDraftPlayerName(tx.description);
    if (!playerName) continue;

    if (typeUpper === 'INJURY PICKUP') {
      const prev = latestInjuryMs.get(playerName);
      if (prev === undefined || txMs > prev) latestInjuryMs.set(playerName, txMs);
    } else {
      const prev = latestAddMs.get(playerName);
      if (prev === undefined || txMs > prev) latestAddMs.set(playerName, txMs);
    }
  }

  const locked = new Set<string>();
  for (const [name, injuryMs] of latestInjuryMs.entries()) {
    const addMs = latestAddMs.get(name);
    if (addMs === undefined || injuryMs >= addMs) {
      locked.add(name);
    }
  }
  return locked;
}

/**
 * Maps normalized post-deadline injury-pickup player names to canonical roster
 * cut identities (`first|last|age|off|def|spec`).
 */
export function resolveLockedCutIdentities(
  roster: CutRosterPlayer[],
  lockedNames: Set<string>,
): Set<string> {
  const out = new Set<string>();
  if (lockedNames.size === 0) return out;
  for (const p of roster) {
    const normName = getCutPlayerNormalizedName(p);
    if (!normName || !lockedNames.has(normName)) continue;
    const id = getCutPlayerIdentity(p);
    if (id) out.add(id);
  }
  return out;
}

/**
 * Returns `true` if `p` matches any identity in `lockedIdentities` (checking
 * canonical identity, stored identity, and age-independent partial key).
 */
export function isPlayerCutLocked(
  p: CutRosterPlayer,
  lockedIdentities?: Set<string> | null,
): boolean {
  if (!lockedIdentities || lockedIdentities.size === 0) return false;
  const canonicalId = getCutPlayerIdentity(p);
  if (canonicalId && lockedIdentities.has(canonicalId)) return true;
  const storedId = (p.identity ?? '').trim().toLowerCase();
  if (storedId && lockedIdentities.has(storedId)) return true;
  const hasFields = Boolean((p.first ?? '').trim() || (p.last ?? '').trim());
  const idParts = (canonicalId || storedId).split('|');
  const pk = hasFields
    ? getCutPartialKey(
        p.first,
        p.last,
        p.offense ?? p.offensePos,
        p.defense ?? p.defensePos,
        p.special ?? p.specialPos,
      )
    : idParts.length >= 6
      ? getCutPartialKey(idParts[0], idParts[1], idParts[3], idParts[4], idParts[5])
      : '';
  const nameKey = getCutPlayerNormalizedName(p);
  for (const lockedId of lockedIdentities) {
    const parts = lockedId.split('|');
    if (parts.length >= 6) {
      if (pk) {
        const lockedPk = getCutPartialKey(parts[0], parts[1], parts[3], parts[4], parts[5]);
        if (lockedPk === pk) return true;
      } else if (nameKey && getCutPlayerNormalizedName({ identity: lockedId }) === nameKey) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Merges persisted cut selections with the current roster, applying the age-change
 * partial-key fallback without double-counting matched entries as orphans.
 * Locked post-deadline injury pickups are consumed (never orphaned) and omitted
 * from `selections` unless `allowLockedOverrides` is true with an explicit
 * `'protected'` or `'pullback'` override.
 */
export function mergeCutsWithRoster(
  roster: CutRosterPlayer[],
  rawSelections: Record<string, string>,
  options?: CutLockOptions,
): { selections: Record<string, CutStatus>; orphanedPlayers: OrphanedCutEntry[] } {
  const normalizedRaw: Record<string, CutStatus> = {};
  const byPartial: Record<string, { rawKey: string; status: CutStatus }> = {};

  for (const [rawKey, rawVal] of Object.entries(rawSelections || {})) {
    const keyLower = rawKey.trim().toLowerCase();
    const status = normalizeCutStatus(rawVal);
    normalizedRaw[keyLower] = status;

    const parts = keyLower.split('|');
    if (parts.length >= 6) {
      const pk = getCutPartialKey(parts[0], parts[1], parts[3], parts[4], parts[5]);
      if (!(pk in byPartial)) {
        byPartial[pk] = { rawKey: keyLower, status };
      }
    }
  }

  const consumedRawKeys = new Set<string>();
  const selections: Record<string, CutStatus> = {};

  for (const p of roster) {
    const canonicalId = getCutPlayerIdentity(p);
    const storedId = (p.identity ?? '').trim().toLowerCase();

    let matchedKey: string | null = null;
    let matchedStatus: CutStatus = 'cut';

    if (canonicalId && canonicalId in normalizedRaw) {
      matchedKey = canonicalId;
      matchedStatus = normalizedRaw[canonicalId];
    } else if (storedId && storedId in normalizedRaw) {
      matchedKey = storedId;
      matchedStatus = normalizedRaw[storedId];
    } else {
      const pk = getCutPartialKey(
        p.first,
        p.last,
        p.offense ?? p.offensePos,
        p.defense ?? p.defensePos,
        p.special ?? p.specialPos,
      );
      if (pk in byPartial) {
        matchedKey = byPartial[pk].rawKey;
        matchedStatus = byPartial[pk].status;
      }
    }

    if (matchedKey) {
      consumedRawKeys.add(matchedKey);
    }

    if (canonicalId) {
      if (isPlayerCutLocked(p, options?.lockedIdentities)) {
        if (options?.allowLockedOverrides && (matchedStatus === 'protected' || matchedStatus === 'pullback')) {
          selections[canonicalId] = matchedStatus;
        }
      } else {
        selections[canonicalId] = matchedStatus;
      }
    }
  }

  const lockedIdentities = options?.lockedIdentities;
  const orphanedPlayers: OrphanedCutEntry[] = [];
  for (const [rawKey, status] of Object.entries(normalizedRaw)) {
    if (consumedRawKeys.has(rawKey) || status === 'cut') continue;
    if (lockedIdentities && isPlayerCutLocked({ identity: rawKey }, lockedIdentities)) continue;
    const parts = rawKey.split('|');
    const name = `${parts[0] ?? ''} ${parts[1] ?? ''}`.trim().toUpperCase();
    orphanedPlayers.push({ id: rawKey, status, name });
  }

  return { selections, orphanedPlayers };
}

/**
 * Resolves a player's effective cut status from `selections`, checking canonical
 * identity, stored identity, and age-independent partial-key fallback.
 */
export function resolvePlayerCutStatus(
  p: CutRosterPlayer,
  selections: Record<string, CutStatus>,
): CutStatus {
  const canonicalId = getCutPlayerIdentity(p);
  if (canonicalId && canonicalId in selections) {
    return selections[canonicalId];
  }
  const storedId = (p.identity ?? '').trim().toLowerCase();
  if (storedId && storedId in selections) {
    return selections[storedId];
  }
  const pk = getCutPartialKey(
    p.first,
    p.last,
    p.offense ?? p.offensePos,
    p.defense ?? p.defensePos,
    p.special ?? p.specialPos,
  );
  for (const [k, st] of Object.entries(selections)) {
    const parts = k.split('|');
    if (parts.length >= 6) {
      const candidatePk = getCutPartialKey(parts[0], parts[1], parts[3], parts[4], parts[5]);
      if (candidatePk === pk) return st;
    }
  }
  return 'cut';
}

/**
 * Resolves a player's cut status while respecting post-deadline injury-pickup locks.
 * Returns `null` for locked players unless `allowLockedOverrides` is true and an
 * explicit `'protected'` or `'pullback'` override is present in `selections`.
 */
export function resolveEffectiveCutStatus(
  p: CutRosterPlayer,
  selections: Record<string, CutStatus>,
  options?: CutLockOptions,
): CutStatus | null {
  if (isPlayerCutLocked(p, options?.lockedIdentities)) {
    if (!options?.allowLockedOverrides) return null;
    const canonicalId = getCutPlayerIdentity(p);
    if (canonicalId && canonicalId in selections) {
      const st = selections[canonicalId];
      return st === 'protected' || st === 'pullback' ? st : null;
    }
    const storedId = (p.identity ?? '').trim().toLowerCase();
    if (storedId && storedId in selections) {
      const st = selections[storedId];
      return st === 'protected' || st === 'pullback' ? st : null;
    }
    const pk = getCutPartialKey(
      p.first,
      p.last,
      p.offense ?? p.offensePos,
      p.defense ?? p.defensePos,
      p.special ?? p.specialPos,
    );
    for (const [k, st] of Object.entries(selections)) {
      const parts = k.split('|');
      if (parts.length >= 6) {
        const candidatePk = getCutPartialKey(parts[0], parts[1], parts[3], parts[4], parts[5]);
        if (candidatePk === pk) {
          return st === 'protected' || st === 'pullback' ? st : null;
        }
      }
    }
    return null;
  }
  return resolvePlayerCutStatus(p, selections);
}

/**
 * Counts protected, pullback, and cut players across the active roster and
 * any preserved orphaned selections (excluding unmarked locked injury pickups).
 */
export function countCutSelections(
  roster: CutRosterPlayer[],
  selections: Record<string, CutStatus>,
  orphanedPlayers: OrphanedCutEntry[] = [],
  options?: CutLockOptions,
): { protected: number; pullback: number; cut: number } {
  let prot = 0;
  let pull = 0;
  let cut = 0;

  for (const p of roster) {
    const st = resolveEffectiveCutStatus(p, selections, options);
    if (st === 'protected') prot++;
    else if (st === 'pullback') pull++;
    else if (st === 'cut') cut++;
  }

  for (const o of orphanedPlayers) {
    if (o.status === 'protected') prot++;
    else if (o.status === 'pullback') pull++;
  }

  return { protected: prot, pullback: pull, cut };
}

function isQbPlayer(p: CutRosterPlayer | undefined): boolean {
  if (!p) return false;
  return ((p.offense ?? p.offensePos) || '').trim().toUpperCase() === 'QB';
}

function isQbIdentity(id: string): boolean {
  return (id.split('|')[3] || '').trim().toUpperCase() === 'QB';
}

/**
 * Validates league limits (max protected, max pullback, max 2 kept QBs) and
 * post-deadline injury-pickup locks, returning the updated selection map or an error.
 */
export function validateAndApplyCutToggle({
  roster,
  selections,
  orphanedPlayers,
  config,
  playerIdentity,
  targetStatus,
  lockedIdentities,
  allowLockedOverrides = false,
}: {
  roster: CutRosterPlayer[];
  selections: Record<string, CutStatus>;
  orphanedPlayers: OrphanedCutEntry[];
  config: CutsConfig;
  playerIdentity: string;
  targetStatus: CutStatus;
  lockedIdentities?: Set<string> | null;
  allowLockedOverrides?: boolean;
}):
  | { ok: true; nextSelections: Record<string, CutStatus>; nextStatus: CutStatus | null }
  | { ok: false; error: string } {
  const canonicalTarget = playerIdentity.trim().toLowerCase();
  const toggledPlayer = roster.find((p) => getCutPlayerIdentity(p) === canonicalTarget);
  const lockOptions: CutLockOptions = { lockedIdentities, allowLockedOverrides };
  const isLocked = toggledPlayer
    ? isPlayerCutLocked(toggledPlayer, lockedIdentities)
    : isPlayerCutLocked({ identity: canonicalTarget }, lockedIdentities);

  if (isLocked && !allowLockedOverrides) {
    return {
      ok: false,
      error: 'Injury pickups after the FA deadline return to Free Agency when healed and cannot be marked.',
    };
  }

  if (isLocked && allowLockedOverrides) {
    const existingOverride =
      canonicalTarget in selections && (selections[canonicalTarget] === 'protected' || selections[canonicalTarget] === 'pullback')
        ? selections[canonicalTarget]
        : null;

    // Clicking 'cut' or re-clicking active override clears back to unmarked/omitted
    if (targetStatus === 'cut' || existingOverride === targetStatus) {
      if (!(canonicalTarget in selections)) {
        return { ok: true, nextSelections: selections, nextStatus: null };
      }
      const nextSelections = { ...selections };
      delete nextSelections[canonicalTarget];
      return { ok: true, nextSelections, nextStatus: null };
    }

    if (isQbPlayer(toggledPlayer)) {
      let otherKeptQBs = 0;
      for (const p of roster) {
        const pid = getCutPlayerIdentity(p);
        if (pid === canonicalTarget) continue;
        if (!isQbPlayer(p)) continue;
        const st = resolveEffectiveCutStatus(p, selections, lockOptions);
        if (st === 'protected' || st === 'pullback') otherKeptQBs++;
      }
      for (const o of orphanedPlayers) {
        if ((o.status === 'protected' || o.status === 'pullback') && isQbIdentity(o.id)) {
          otherKeptQBs++;
        }
      }
      if (otherKeptQBs >= 2) {
        return { ok: false, error: 'You can only keep a maximum of 2 QBs.' };
      }
    }

    const counts = countCutSelections(roster, selections, orphanedPlayers, lockOptions);
    if (targetStatus === 'protected' && existingOverride !== 'protected' && counts.protected >= config.protectedLimit) {
      return { ok: false, error: `Limit ${config.protectedLimit} Protected players reached.` };
    }
    if (targetStatus === 'pullback' && existingOverride !== 'pullback' && counts.pullback >= config.pullbackLimit) {
      return { ok: false, error: `Limit ${config.pullbackLimit} Pullback players reached.` };
    }

    return {
      ok: true,
      nextSelections: { ...selections, [canonicalTarget]: targetStatus },
      nextStatus: targetStatus,
    };
  }

  const currentStatus: CutStatus = selections[canonicalTarget] ?? 'cut';

  // Clicking an already-active protected/pullback toggles back to 'cut'
  const nextStatus: CutStatus =
    targetStatus !== 'cut' && currentStatus === targetStatus ? 'cut' : targetStatus;

  if (nextStatus === 'cut' && currentStatus === 'cut') {
    return { ok: true, nextSelections: selections, nextStatus: 'cut' };
  }

  if (nextStatus === 'protected' || nextStatus === 'pullback') {
    if (isQbPlayer(toggledPlayer)) {
      let otherKeptQBs = 0;
      for (const p of roster) {
        const pid = getCutPlayerIdentity(p);
        if (pid === canonicalTarget) continue;
        if (!isQbPlayer(p)) continue;
        const st = resolveEffectiveCutStatus(p, selections, lockOptions);
        if (st === 'protected' || st === 'pullback') otherKeptQBs++;
      }
      for (const o of orphanedPlayers) {
        if ((o.status === 'protected' || o.status === 'pullback') && isQbIdentity(o.id)) {
          otherKeptQBs++;
        }
      }
      if (otherKeptQBs >= 2) {
        return { ok: false, error: 'You can only keep a maximum of 2 QBs.' };
      }
    }

    const counts = countCutSelections(roster, selections, orphanedPlayers, lockOptions);
    if (nextStatus === 'protected' && currentStatus !== 'protected' && counts.protected >= config.protectedLimit) {
      return { ok: false, error: `Limit ${config.protectedLimit} Protected players reached.` };
    }
    if (nextStatus === 'pullback' && currentStatus !== 'pullback' && counts.pullback >= config.pullbackLimit) {
      return { ok: false, error: `Limit ${config.pullbackLimit} Pullback players reached.` };
    }
  }

  return {
    ok: true,
    nextSelections: { ...selections, [canonicalTarget]: nextStatus },
    nextStatus,
  };
}

/**
 * Builds the full POST `/api/cuts` selections array from the complete roster
 * and any preserved orphaned entries, omitting unmarked locked injury pickups.
 */
export function buildCutsPostPayload(
  roster: CutRosterPlayer[],
  selections: Record<string, CutStatus>,
  orphanedPlayers: OrphanedCutEntry[],
  options?: CutLockOptions,
): Array<{ identity: string; status: CutStatus }> {
  const payload: Array<{ identity: string; status: CutStatus }> = [];
  for (const p of roster) {
    const id = getCutPlayerIdentity(p);
    if (!id) continue;
    const effectiveStatus = resolveEffectiveCutStatus(p, selections, options);
    if (effectiveStatus === null) continue;
    payload.push({ identity: id, status: effectiveStatus });
  }
  const lockedIdentities = options?.lockedIdentities;
  for (const o of orphanedPlayers) {
    if (lockedIdentities && isPlayerCutLocked({ identity: o.id }, lockedIdentities)) continue;
    payload.push({ identity: o.id, status: o.status });
  }
  return payload;
}

export interface TeamCutHistoryRow {
  year: number | null;
  firstName: string | null;
  lastName: string | null;
  status: string | null;
  datetime: string | null;
}

export interface DraftPickCutMatch {
  year: number;
  datetime: string | null;
  formattedDate: string;
}

/**
 * Normalizes a drafted player string or full name for draft-history cut matching.
 * Strips an optional leading position prefix such as `"OLB - "` or `"WR/RET - "`.
 */
export function normalizeDraftPlayerName(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/^[A-Z0-9/-]+\s*-\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Formats a cut submission timestamp in Eastern time (`"Dec 11, 2026"`), falling
 * back to `fallbackYear` when the timestamp is missing or unparseable.
 */
export function formatCutDate(datetime: string | null | undefined, fallbackYear?: number | null): string {
  const raw = (datetime ?? '').trim();
  if (raw) {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'America/New_York',
      });
    }
  }
  return fallbackYear ? String(fallbackYear) : '';
}

/**
 * Resolves whether a drafted pick's latest season-end Roster Cut record (on or
 * after the pick's draft year) has status `'cut'`. Returns `null` if never cut
 * or if the latest record is `'protected'` / `'pullback'`.
 */
export function findDraftPickCutInfo(
  pick: { draftedPlayer?: string | null; year?: string | number | null },
  historyRows: TeamCutHistoryRow[],
  liveOverlay?: { year: string; selections: Record<string, CutStatus> },
): DraftPickCutMatch | null {
  const pickName = normalizeDraftPlayerName(pick.draftedPlayer);
  if (!pickName) return null;

  const parsedPickYear = parseInt(String(pick.year ?? ''), 10);
  const pickYear = Number.isFinite(parsedPickYear) ? parsedPickYear : 0;

  type Candidate = { year: number; status: CutStatus; datetime: string | null };
  const candidates: Candidate[] = [];

  for (const row of historyRows) {
    if (row.year == null || row.year < pickYear) continue;
    const rowName = normalizeDraftPlayerName(`${row.firstName ?? ''} ${row.lastName ?? ''}`);
    if (rowName !== pickName) continue;
    candidates.push({
      year: row.year,
      status: normalizeCutStatus(row.status),
      datetime: row.datetime ?? null,
    });
  }

  if (liveOverlay) {
    const overlayYear = parseInt(liveOverlay.year, 10);
    if (Number.isFinite(overlayYear) && overlayYear >= pickYear) {
      let overlayStatus: CutStatus | null = null;
      for (const [key, st] of Object.entries(liveOverlay.selections)) {
        const parts = key.split('|');
        const keyName = normalizeDraftPlayerName(`${parts[0] ?? ''} ${parts[1] ?? ''}`);
        if (keyName === pickName) {
          overlayStatus = st;
          break;
        }
      }
      if (overlayStatus !== null) {
        const existingIdx = candidates.findIndex((c) => c.year === overlayYear);
        if (existingIdx >= 0) {
          candidates[existingIdx] = {
            year: overlayYear,
            status: overlayStatus,
            datetime: candidates[existingIdx].datetime,
          };
        } else {
          candidates.push({ year: overlayYear, status: overlayStatus, datetime: null });
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year;
    const ta = a.datetime ? Date.parse(a.datetime) : 0;
    const tb = b.datetime ? Date.parse(b.datetime) : 0;
    return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
  });

  const latest = candidates[0];
  if (latest.status !== 'cut') return null;

  return {
    year: latest.year,
    datetime: latest.datetime,
    formattedDate: formatCutDate(latest.datetime, latest.year),
  };
}

