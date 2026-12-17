'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import Link from 'next/link';
import PlayerCard from '@/components/PlayerCard';
import NflStatsTab, { NflStatsCutsProps } from '@/components/NflStatsTab';
import { CutStatusToggle, CutStatusMiniBadge, CutsSummaryBar, CutsSaveState } from '@/components/CutStatusControls';
import {
  CutStatus,
  CutStatusFilter,
  CutsConfig,
  OrphanedCutEntry,
  TeamCutHistoryRow,
  DraftPickCutMatch,
  parseCutsConfig,
  isCutsDeadlinePassed,
  mergeCutsWithRoster,
  resolveEffectiveCutStatus,
  isPlayerCutLocked,
  countCutSelections,
  validateAndApplyCutToggle,
  buildCutsPostPayload,
  getCutPlayerIdentity,
  findDraftPickCutInfo,
} from '@/lib/cutSelections';
import TeamSelector from '@/components/TeamSelector';
import { useTeam } from '@/context/TeamContext';
import { useSession } from "next-auth/react";
import { useSearchParams } from 'next/navigation';
import { Search, ChevronRight, Star, Activity, GraduationCap, ShieldCheck, Mail, Phone, Users, Loader2, X, ShoppingCart, Scissors } from 'lucide-react';
import { getNormalizedCategories, positionWeights, formatPhone } from '@/lib/utils';
import { Player, DraftPick, Team, StandingRow, ScheduleGame } from '../../types';

const ROSTER_SHOW_CUTS_STORAGE_KEY = 'gfl-rosters-show-cuts';

interface RosterPlayer extends Player {
  group?: string;
  offensePos?: string;
  defensePos?: string;
  specialPos?: string;
  isIR?: boolean;
}

const positionOrder = [
  'QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'DB', 'K', 'P'
];

export default function RosterPage() {
  return (
    <Suspense fallback={<div className="p-20 text-center font-black animate-pulse text-slate-400 uppercase italic">Loading Personnel Files...</div>}>
      <RosterContent />
    </Suspense>
  );
}

function RosterContent() {
  const { data: session, status } = useSession();
  const { selectedTeam, setSelectedTeam, initTeam } = useTeam();
  const searchParams = useSearchParams();
  const [data, setData] = useState<{ 
    teamKey: string,
    roster: RosterPlayer[], 
    picks: DraftPick[], 
    history: DraftPick[], 
    schedule: ScheduleGame[], 
    stats: StandingRow & { diff: number, currentYear: string, rosterLimit: number }, 
    coachContact?: Team,
    injuryPickups?: number
  } | null>(null);
  const [rules, setRules] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [sortBy, setSortBy] = useState<'default' | 'name' | 'pos'>('default');
  const [activeTab, setActiveTab] = useState<'ROSTER' | 'HISTORY' | 'STATS'>('ROSTER');
  const [viewingPlayer, setViewingPlayer] = useState<Player | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [tradeBlock, setTradeBlock] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [tradeBlockForm, setTradeBlockForm] = useState<{ player: Player; asking: string } | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState<Player | null>(null);
  const [detailLoading, setDetailLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [cutsConfig, setCutsConfig] = useState<CutsConfig>({
    cutsYear: '',
    protectedLimit: 30,
    pullbackLimit: 8,
    cutsDueDate: '',
  });
  const [cutSelections, setCutSelections] = useState<Record<string, CutStatus>>({});
  const [orphanedCuts, setOrphanedCuts] = useState<OrphanedCutEntry[]>([]);
  const [lockedInjuryPickups, setLockedInjuryPickups] = useState<Set<string>>(() => new Set());
  const [serverIsPrivileged, setServerIsPrivileged] = useState<boolean | null>(null);
  const [cutStatusFilter, setCutStatusFilter] = useState<CutStatusFilter>('all');
  const [cutsSaveState, setCutsSaveState] = useState<CutsSaveState>('idle');
  const [cutsLoaded, setCutsLoaded] = useState(false);
  const [cutsLoading, setCutsLoading] = useState(false);
  const [cutsError, setCutsError] = useState<string | null>(null);
  const [showCutsControls, setShowCutsControls] = useState(false);
  const [teamCutHistory, setTeamCutHistory] = useState<TeamCutHistoryRow[]>([]);
  const [cutHistoryLoading, setCutHistoryLoading] = useState(false);

  const hasSynced = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<{
    team: string;
    year: string;
    payload: Array<{ identity: string; status: CutStatus }>;
    prevSelections: Record<string, CutStatus>;
  } | null>(null);
  const lastSavedSelectionsRef = useRef<Record<string, CutStatus>>({});
  const mutatedTeamsRef = useRef<Set<string>>(new Set());
  const mutatedHistoryTeamsRef = useRef<Set<string>>(new Set());
  const loadedCutsKeyRef = useRef<string>('');
  const loadedCutHistoryTeamRef = useRef<string>('');
  const cutsLoadSeqRef = useRef(0);
  const cutHistorySeqRef = useRef(0);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    try {
      if (localStorage.getItem(ROSTER_SHOW_CUTS_STORAGE_KEY) === 'true') {
        setShowCutsControls(true);
      }
    } catch { /* ignore storage errors */ }
  }, []);

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  }, []);

  const flushPendingSave = useCallback(async (
    pending: {
      team: string;
      year: string;
      payload: Array<{ identity: string; status: CutStatus }>;
      prevSelections: Record<string, CutStatus>;
    },
    options: { keepalive?: boolean; isCurrentTeam?: boolean } = {},
  ) => {
    const { keepalive = false, isCurrentTeam = true } = options;
    if (pendingSaveRef.current === pending) {
      pendingSaveRef.current = null;
    }
    if (isCurrentTeam) {
      setCutsSaveState('saving');
    }
    try {
      const res = await fetch('/api/cuts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ team: pending.team, year: pending.year, selections: pending.payload }),
        keepalive,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const msg = (errData as { error?: string }).error || 'Failed to save cut selections.';
        if (isCurrentTeam && !pendingSaveRef.current) {
          setCutSelections(pending.prevSelections);
          setCutsSaveState('error');
          showToast(msg, 'error');
        }
        return;
      }
      mutatedTeamsRef.current.add(`${pending.team.toUpperCase()}|${pending.year}`);
      mutatedHistoryTeamsRef.current.add(pending.team.toUpperCase());
      const savedMap: Record<string, CutStatus> = {};
      for (const item of pending.payload) {
        savedMap[item.identity.trim().toLowerCase()] = item.status;
      }
      lastSavedSelectionsRef.current = savedMap;
      if (isCurrentTeam && !pendingSaveRef.current) {
        setCutsSaveState('saved');
        if (savedClearTimerRef.current) clearTimeout(savedClearTimerRef.current);
        savedClearTimerRef.current = setTimeout(() => {
          setCutsSaveState((cur) => (cur === 'saved' ? 'idle' : cur));
        }, 2500);
      }
    } catch {
      if (isCurrentTeam && !pendingSaveRef.current) {
        setCutSelections(pending.prevSelections);
        setCutsSaveState('error');
        showToast('Network error saving cut selections.', 'error');
      }
    }
  }, [showToast]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (savedClearTimerRef.current) clearTimeout(savedClearTimerRef.current);
      if (pendingSaveRef.current) {
        const pending = pendingSaveRef.current;
        pendingSaveRef.current = null;
        void flushPendingSave(pending, { keepalive: true, isCurrentTeam: false });
      }
    };
  }, [flushPendingSave]);

  const fetchTradeBlockStatus = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(
        '/api/trade-block',
        fresh ? { cache: 'reload', headers: { 'x-fresh': '1' } } : undefined
      );
      if (res.ok) {
        const players: { playerId: string }[] = await res.json();
        setTradeBlock(new Set(players.map(p => p.playerId)));
      }
    } catch (error) {
      console.error("Failed to fetch trade block status:", error);
    }
  }, []);

  useEffect(() => {
    fetchTradeBlockStatus();
  }, [fetchTradeBlockStatus]);

  // 🚀 HELPER: Normalize names for bulletproof matching
  const normalize = useCallback((s: string | number | null | undefined) => (s || "").toString().replace(/^[xXyY*][- ]+/g, '').replace(/[^a-z0-9 ]/gi, '').trim().toUpperCase(), []);

  useEffect(() => {
    if (status === "authenticated" && (session?.user as { id?: string })?.id && !hasSynced.current) {
      hasSynced.current = true;
      const sessionId = (session.user as { id?: string }).id || '';
      const saved = localStorage.getItem('gfl-selected-team');
      if (!saved || saved === sessionId) {
        // No saved preference, or localStorage was poisoned by a previous auto-select —
        // clear it and default to the user's own team without persisting
        localStorage.removeItem('gfl-selected-team');
        initTeam(sessionId);
      }
    }
  }, [status, session, initTeam]);

  // --- HANDLE INCOMING TEAM LINK ---
  useEffect(() => {
    const teamParam = searchParams.get('team');
    if (teamParam) {
      setSelectedTeam(teamParam.toUpperCase());
    }
  }, [searchParams, setSelectedTeam]);

  useEffect(() => {
    if (!selectedTeam) return;

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (pendingSaveRef.current) {
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      void flushPendingSave(pending, { isCurrentTeam: false });
    }

    const seq = ++loadSeqRef.current;
    loadedCutsKeyRef.current = '';
    loadedCutHistoryTeamRef.current = '';
    setLoading(true);
    setCutsLoaded(false);
    setCutsLoading(false);
    setCutsError(null);
    setCutSelections({});
    setOrphanedCuts([]);
    setLockedInjuryPickups(new Set());
    setServerIsPrivileged(null);
    setTeamCutHistory([]);
    setCutHistoryLoading(false);
    setCutsSaveState('idle');
    setCutStatusFilter('all');

    const loadFranchiseData = async () => {
      try {
        // No cache-busters — these responses set private max-age headers the
        // browser should honor. The roster (the page's primary content) only
        // depends on selectedTeam, so it joins the first parallel batch
        // instead of waiting a full round-trip behind it.
        const [standingsRes, rulesRes, draftPicksRes, teamsRes, rosterRes] = await Promise.all([
          fetch('/api/standings'),
          fetch('/api/rules'),
          fetch(`/api/draft-picks?owner=${encodeURIComponent(selectedTeam)}`),
          fetch('/api/teams'),
          fetch(`/api/rosters/${selectedTeam}`)
        ]);

        const standingsData = await standingsRes.json();
        const rulesData = await rulesRes.json();
        
        const requirements: Record<string, number> = {};
        rulesData.forEach((r: { setting: string; value: string }) => {
          if (r.setting?.startsWith('min_')) {
            requirements[r.setting.replace('min_', '').toUpperCase()] = Number(r.value);
          }
        });
        setRules(requirements);
        const parsedCutsCfg = parseCutsConfig(rulesData);
        setCutsConfig(parsedCutsCfg);
        const allDraftPicks = await draftPicksRes.json();
        const allTeams = await teamsRes.json();

        const target = normalize(selectedTeam);

        // 🚀 RESOLVE IDENTITY: Find the team in the official registry
        const coachContact = allTeams.find((t: Team) => 
          normalize(t.short) === target || 
          normalize(t.teamshort) === target ||
          normalize(t.name) === target ||
          normalize(t.team) === target ||
          (t.nickname && normalize(t.nickname) === target)
        );

        const targetShort = normalize(coachContact?.teamshort || coachContact?.short || selectedTeam);
        const targetName = normalize(coachContact?.team || coachContact?.name || selectedTeam);
        const displayFullName = coachContact ? `${coachContact.team} ${coachContact.nickname}` : selectedTeam;

        const yearRule = rulesData.find((r: { setting: string }) => r.setting === 'cuts_year');
        const DYNAMIC_YEAR = yearRule?.value ? yearRule.value.toString() : "2025";

        // 🚀 ROBUST MATCHING: Find the standings entry using normalized keys
        const teamEntry = standingsData.find((s: StandingRow) => {
          const sName = normalize(s.team);
          const sShort = normalize(s.teamshort || s.short);
          const matchesTeam = sName === targetShort || sName === targetName || (sShort && (sShort === targetShort || sShort === targetName));
          
          const yearMatch = s.year?.toString() === DYNAMIC_YEAR;
          return matchesTeam && yearMatch;
        });

        // Only the schedule fetch needs the resolved teamEntry
        const scheduleRes = await fetch(`/api/schedule?team=${teamEntry?.teamshort || selectedTeam}`);

        const rosterData = await rosterRes.json();
        const scheduleData = await scheduleRes.json();

        if (seq !== loadSeqRef.current) return;

        const limitRule = rulesData.find((r: { setting: string; value: string }) => r.setting === 'limit_roster');
        const rosterLimit = limitRule ? Number(limitRule.value) : 53;

        let pf = 0; let pa = 0;
        // 🚀 ACCURATE DIFF: Calculate PF/PA using normalized identity
        const currentGames = scheduleData.filter((g: ScheduleGame) => g.year?.toString() === DYNAMIC_YEAR && g.status === "Final");
        currentGames.forEach((game: ScheduleGame) => {
            const cleanHome = normalize(game.home);
            const cleanVisitor = normalize(game.visitor);
            const isHome = cleanHome === targetShort || cleanHome === targetName;
            const isVisitor = cleanVisitor === targetShort || cleanVisitor === targetName;
            
            if (isHome) { pf += Number(game.hScore || 0); pa += Number(game.vScore || 0); }
            else if (isVisitor) { pf += Number(game.vScore || 0); pa += Number(game.hScore || 0); }
        });

        // Filter for history: Match by team code in parentheses or full string
        const history = Array.isArray(allDraftPicks) ? allDraftPicks.filter((p: { currentOwner: string; draftedPlayer: string }) => {
          const ownerStr = p.currentOwner || "";
          const match = ownerStr.match(/\(([^)]+)\)/);
          const code = (match ? match[1] : ownerStr).trim().toUpperCase();
          return code === selectedTeam.trim().toUpperCase() && 
                 p.draftedPlayer && p.draftedPlayer.trim() !== "" && !p.draftedPlayer.includes("SKIPPED");
        }).sort((a: { year: number; overall: number }, b: { year: number; overall: number }) => Number(b.year) - Number(a.year) || Number(a.overall) - Number(b.overall)) : [];

        setData({
          teamKey: selectedTeam.toUpperCase(),
          roster: rosterData.roster || [],
          picks: rosterData.picks || [],
          history: history,
          schedule: scheduleData || [],
          stats: { 
            won: 0,
            lost: 0,
            tie: 0,
            pct: 0,
            offPts: 0,
            defPts: 0,
            ...teamEntry, 
            team: displayFullName, // Use the resolved full name for display
            diff: pf - pa, 
            currentYear: DYNAMIC_YEAR, 
            rosterLimit 
          },
          coachContact,
          injuryPickups: rosterData.injuryPickups || 0
        });
      } catch (err) { 
        console.error(err); 
        if (seq === loadSeqRef.current) {
          setError('Failed to load franchise data. Please try refreshing the page.');
        }
      } finally { 
        if (seq === loadSeqRef.current) {
          setLoading(false); 
        }
      }
    };
    loadFranchiseData();
  }, [selectedTeam, normalize, flushPendingSave]);

  const jwtIsCommissioner = useMemo(() => {
    const userRole = ((session?.user as { role?: string })?.role || '').toLowerCase();
    return userRole === 'admin' || userRole === 'superuser';
  }, [session]);
  const isCommissioner = serverIsPrivileged ?? jwtIsCommissioner;

  useEffect(() => {
    if (
      status !== 'authenticated' ||
      !showCutsControls ||
      !selectedTeam ||
      !cutsConfig.cutsYear ||
      !data ||
      data.teamKey !== selectedTeam.toUpperCase()
    ) {
      return;
    }
    const cutsKey = `${selectedTeam.toUpperCase()}|${cutsConfig.cutsYear}`;
    if (loadedCutsKeyRef.current === cutsKey) return;

    const seq = ++cutsLoadSeqRef.current;
    const wasMutated = mutatedTeamsRef.current.has(cutsKey);
    const cutsUrl = `/api/cuts?team=${encodeURIComponent(selectedTeam)}&year=${encodeURIComponent(cutsConfig.cutsYear)}`;

    setCutsLoading(true);
    setCutsError(null);

    const loadCuts = async () => {
      try {
        const cutsRes = await fetch(cutsUrl, wasMutated ? { cache: 'reload' } : undefined);
        if (seq !== cutsLoadSeqRef.current) return;

        if (cutsRes.ok) {
          if (wasMutated) mutatedTeamsRef.current.delete(cutsKey);
          const cutsJson = await cutsRes.json();
          if (seq !== cutsLoadSeqRef.current) return;
          const lockedSet = new Set<string>(
            Array.isArray(cutsJson?.lockedInjuryPickups)
              ? cutsJson.lockedInjuryPickups.map((s: string) => String(s).trim().toLowerCase()).filter(Boolean)
              : [],
          );
          const resolvedPrivileged =
            typeof cutsJson?.isPrivileged === 'boolean' ? cutsJson.isPrivileged : jwtIsCommissioner;
          const mergedCuts = mergeCutsWithRoster(data.roster, cutsJson?.selections || {}, {
            lockedIdentities: lockedSet,
            allowLockedOverrides: resolvedPrivileged,
          });
          setServerIsPrivileged(typeof cutsJson?.isPrivileged === 'boolean' ? cutsJson.isPrivileged : null);
          setLockedInjuryPickups(lockedSet);
          setCutSelections(mergedCuts.selections);
          setOrphanedCuts(mergedCuts.orphanedPlayers);
          lastSavedSelectionsRef.current = mergedCuts.selections;
          loadedCutsKeyRef.current = cutsKey;
          setCutsLoaded(true);
        } else if (cutsRes.status !== 401) {
          setCutsError('Could not load saved cut selections. Editing is disabled to prevent overwriting saved cuts.');
        }
      } catch {
        if (seq === cutsLoadSeqRef.current) {
          setCutsError('Could not load saved cut selections. Editing is disabled to prevent overwriting saved cuts.');
        }
      } finally {
        if (seq === cutsLoadSeqRef.current) {
          setCutsLoading(false);
        }
      }
    };

    void loadCuts();
  }, [status, showCutsControls, data, selectedTeam, cutsConfig.cutsYear, jwtIsCommissioner]);

  useEffect(() => {
    if (activeTab !== 'HISTORY' || status !== 'authenticated' || !selectedTeam) return;
    const teamUpper = selectedTeam.toUpperCase();
    const wasMutated = mutatedHistoryTeamsRef.current.has(teamUpper);
    if (loadedCutHistoryTeamRef.current === teamUpper && !wasMutated) return;

    const seq = ++cutHistorySeqRef.current;
    setCutHistoryLoading(true);

    const loadCutHistory = async () => {
      try {
        const res = await fetch(
          `/api/cuts?team=${encodeURIComponent(selectedTeam)}&history=true`,
          wasMutated ? { cache: 'reload' } : undefined,
        );
        if (seq !== cutHistorySeqRef.current) return;
        if (res.ok) {
          mutatedHistoryTeamsRef.current.delete(teamUpper);
          const json = await res.json();
          if (seq !== cutHistorySeqRef.current) return;
          setTeamCutHistory(Array.isArray(json.history) ? json.history : []);
          loadedCutHistoryTeamRef.current = teamUpper;
        }
      } catch {
        // Non-fatal: Draft History still renders picks without cut badges
      } finally {
        if (seq === cutHistorySeqRef.current) {
          setCutHistoryLoading(false);
        }
      }
    };

    void loadCutHistory();
  }, [activeTab, status, selectedTeam]);

  const handlePlayerDetails = useCallback((p: Player) => {
    setDetailLoading(p.identity);
    fetch(`/api/players/details/${encodeURIComponent(p.identity)}`)
      .then(r => r.json())
      .then(data => { setViewingPlayer(data); setDetailLoading(null); })
      .catch(() => setDetailLoading(null));
  }, []);

  const handleToggleTradeBlock = useCallback((player: Player) => {
    if (tradeBlock.has(player.identity)) {
      setRemoveConfirm(player);
    } else {
      setTradeBlockForm({ player, asking: '' });
    }
  }, [tradeBlock]);

  const handleConfirmRemove = useCallback(async (player: Player) => {
    try {
      const response = await fetch(`/api/trade-block?playerId=${encodeURIComponent(player.identity)}`, { method: 'DELETE' });
      if (response.ok) {
        showToast(`${player.name} removed from the trade block.`);
        await fetchTradeBlockStatus(true);
      } else {
        showToast('Failed to remove player from trade block.', 'error');
      }
    } catch {
      showToast('Error removing player from trade block.', 'error');
    } finally {
      setRemoveConfirm(null);
    }
  }, [fetchTradeBlockStatus, showToast]);

  const handleConfirmAdd = useCallback(async (player: Player, asking: string) => {
    try {
      const response = await fetch('/api/trade-block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerId: player.identity,
          playerName: player.name,
          team: selectedTeam,
          position: player.pos,
          asking,
        }),
      });
      if (response.ok) {
        showToast(`${player.name} added to the trade block.`);
        await fetchTradeBlockStatus(true);
      } else {
        const errorData = await response.json();
        showToast(`Failed: ${errorData.message}`, 'error');
      }
    } catch {
      showToast('Error posting to trade block.', 'error');
    } finally {
      setTradeBlockForm(null);
    }
  }, [selectedTeam, fetchTradeBlockStatus, showToast]);

  const canEdit = useMemo(() => {
    if (status !== 'authenticated' || !data?.coachContact || !session?.user) return false;
    const sessionUserId = ((session.user as { id?: string })?.id || '').toUpperCase();
    return (
      sessionUserId === (data.coachContact.short || '').toUpperCase() ||
      sessionUserId === (data.coachContact.teamshort || '').toUpperCase()
    );
  }, [status, session, data?.coachContact]);

  const isCutsExpired = useMemo(
    () => isCutsDeadlinePassed(cutsConfig.cutsDueDate),
    [cutsConfig.cutsDueDate],
  );

  const canEditCuts = useMemo(() => {
    if (status !== 'authenticated' || !session?.user || isCutsExpired) return false;
    if (isCommissioner) return true;
    const sessionUserId = ((session.user as { id?: string })?.id || '').toUpperCase();
    if (!sessionUserId) return false;
    return (
      sessionUserId === selectedTeam.toUpperCase() ||
      sessionUserId === (data?.coachContact?.short || '').toUpperCase() ||
      sessionUserId === (data?.coachContact?.teamshort || '').toUpperCase()
    );
  }, [status, session, isCutsExpired, isCommissioner, selectedTeam, data?.coachContact]);

  const lockOptions = useMemo(() => ({
    lockedIdentities: lockedInjuryPickups,
    allowLockedOverrides: isCommissioner,
  }), [lockedInjuryPickups, isCommissioner]);

  const cutCounts = useMemo(
    () => countCutSelections(data?.roster || [], cutSelections, orphanedCuts, lockOptions),
    [data?.roster, cutSelections, orphanedCuts, lockOptions],
  );

  const lockedRosterCount = useMemo(() => {
    if (!data?.roster || lockedInjuryPickups.size === 0) return 0;
    return data.roster.filter(p => isPlayerCutLocked(p, lockedInjuryPickups)).length;
  }, [data?.roster, lockedInjuryPickups]);

  const handleCutToggle = useCallback((playerIdentity: string, targetStatus: CutStatus) => {
    if (!canEditCuts || !data?.roster || !cutsConfig.cutsYear) return;
    const res = validateAndApplyCutToggle({
      roster: data.roster,
      selections: cutSelections,
      orphanedPlayers: orphanedCuts,
      config: cutsConfig,
      playerIdentity,
      targetStatus,
      lockedIdentities: lockedInjuryPickups,
      allowLockedOverrides: isCommissioner,
    });
    if (!res.ok) {
      showToast(res.error, 'error');
      return;
    }
    if (res.nextSelections === cutSelections) return;

    setCutSelections(res.nextSelections);
    setCutsSaveState('pending');
    const payload = buildCutsPostPayload(data.roster, res.nextSelections, orphanedCuts, lockOptions);
    const pending = {
      team: selectedTeam,
      year: cutsConfig.cutsYear,
      payload,
      prevSelections: lastSavedSelectionsRef.current,
    };
    pendingSaveRef.current = pending;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void flushPendingSave(pending, { isCurrentTeam: true });
    }, 1200);
  }, [canEditCuts, data?.roster, cutsConfig, cutSelections, orphanedCuts, lockedInjuryPickups, isCommissioner, lockOptions, selectedTeam, showToast, flushPendingSave]);

  const showActiveCuts = showCutsControls && cutsLoaded;

  const handleToggleShowCuts = useCallback(() => {
    const next = !showCutsControls;
    if (!next) {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingSaveRef.current) {
        const pending = pendingSaveRef.current;
        pendingSaveRef.current = null;
        void flushPendingSave(pending, { isCurrentTeam: true });
      }
      setCutStatusFilter('all');
    }
    try {
      localStorage.setItem(ROSTER_SHOW_CUTS_STORAGE_KEY, String(next));
    } catch { /* ignore storage errors */ }
    setShowCutsControls(next);
  }, [showCutsControls, flushPendingSave]);

  const nflStatsCutsProps = useMemo<NflStatsCutsProps | undefined>(() => {
    if (!showActiveCuts) return undefined;
    return {
      config: cutsConfig,
      counts: cutCounts,
      selections: cutSelections,
      lockedIdentities: lockedInjuryPickups,
      lockedCount: lockedRosterCount,
      isCommissioner,
      statusFilter: cutStatusFilter,
      onStatusFilterChange: setCutStatusFilter,
      canEdit: canEditCuts,
      isExpired: isCutsExpired,
      saveState: cutsSaveState,
      onToggle: handleCutToggle,
    };
  }, [showActiveCuts, cutsConfig, cutCounts, cutSelections, lockedInjuryPickups, lockedRosterCount, isCommissioner, cutStatusFilter, canEditCuts, isCutsExpired, cutsSaveState, handleCutToggle]);

  const recentForm = useMemo(() => {
    if (!data?.schedule || !data?.stats?.currentYear || !data?.coachContact) return [];
    const teamShort = normalize(data.coachContact.short);
    const teamName = normalize(data.coachContact.name);

    return data.schedule
      .filter((g: ScheduleGame) => {
        const matchesYear = g.year?.toString() === data.stats.currentYear;
        const isFinal = g.status === "Final";
        const cleanHome = normalize(g.home);
        const cleanVisitor = normalize(g.visitor);
        const isMyTeam = cleanHome === teamShort || cleanHome === teamName || 
                         cleanVisitor === teamShort || cleanVisitor === teamName;
        return matchesYear && isFinal && isMyTeam;
      })
      .sort((a, b) => Number(a.week || 0) - Number(b.week || 0))
      .slice(-5)
      .map(game => {
        const cleanHome = normalize(game.home);
        const isHome = cleanHome === teamShort || cleanHome === teamName;
        return isHome ? (Number(game.hScore || 0) > Number(game.vScore || 0)) : (Number(game.vScore || 0) > Number(game.hScore || 0));
      });
  }, [data, normalize]);

  const rosterStatus = useMemo(() => {
    if (!data?.roster) return { active: 0, ir: 0, injuryPickups: 0 };
    const nonIr = data.roster.filter(p => !p.isIR).length;
    const ir = data.roster.filter(p => p.isIR).length;
    const injuryPickups = data.injuryPickups || 0;
    return {
      active: Math.max(0, nonIr - injuryPickups),
      ir,
      injuryPickups
    };
  }, [data?.roster, data?.injuryPickups]);

  const teamNeeds = useMemo(() => {
    if (!data?.roster || Object.keys(rules).length === 0) return [];
    const counts: Record<string, number> = {};
    data?.roster?.forEach(p => {
      // Count player in all eligible position categories (e.g. DE-LB in both DL and LB)
      const slots = [p.offensePos, p.defensePos, p.specialPos].filter((s): s is string => Boolean(s));
      const uniqueCats = new Set<string>();
      slots.forEach(slot => {
        getNormalizedCategories(slot).forEach(cat => uniqueCats.add(cat));
      });
      uniqueCats.forEach(cat => {
        counts[cat] = (counts[cat] || 0) + 1;
      });
    });
    return Object.entries(rules).map(([pos, min]) => {
      const current = counts[pos] || 0;
      return { pos, current, min, status: (min - current) > 0 ? 'THIN' : 'SOLID' };
    });
  }, [data?.roster, rules]);

  const complianceIssues = useMemo(() => {
    return teamNeeds.filter(n => n.status === 'THIN');
  }, [teamNeeds]);

  const sortedGroups = useMemo(() => {
    if (!data?.roster) return { OFF: [] as RosterPlayer[], DEF: [] as RosterPlayer[], SPEC: [] as RosterPlayer[] };
    const filtered = data.roster.filter(p => {
      const matchesSearch = (p.name || '').toLowerCase().includes(searchTerm.toLowerCase()) || (p.pos || '').toLowerCase().includes(searchTerm.toLowerCase());
      if (!matchesSearch) return false;
      if (cutStatusFilter !== 'all' && showActiveCuts) {
        return resolveEffectiveCutStatus(p, cutSelections, lockOptions) === cutStatusFilter;
      }
      return true;
    });
    const sortFn = (players: Player[]) => [...players].sort((a, b) => {
        if (sortBy === 'name') return (a.name || '').split(' ').pop()!.localeCompare((b.name || '').split(' ').pop()!);
        const posA = (a.pos || '').split('-')[0].trim();
        const posB = (b.pos || '').split('-')[0].trim();
        if (sortBy === 'pos') return posA.localeCompare(posB);
        return (positionWeights[posA] || 99) - (positionWeights[posB] || 99);
    });
    return {
      OFF: sortFn(filtered.filter(p => p.group === 'OFF')),
      DEF: sortFn(filtered.filter(p => p.group === 'DEF')),
      SPEC: sortFn(filtered.filter(p => p.group && ['SPEC', 'ST', 'SPECIAL'].includes(p.group))),
    };
  }, [data, sortBy, searchTerm, cutStatusFilter, showActiveCuts, cutSelections, lockOptions]);

  const filteredHistory = useMemo(() => {
    if (!data?.history) return [];
    return data?.history?.filter(p => 
      (p.draftedPlayer || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (p.year || '').toString().includes(searchTerm)
    );
  }, [data?.history, searchTerm]);

  const draftHistoryCutMap = useMemo(() => {
    const map = new Map<string, DraftPickCutMatch>();
    if (activeTab !== 'HISTORY') return map;
    const liveOverlay =
      cutsLoaded && cutsConfig.cutsYear
        ? { year: cutsConfig.cutsYear, selections: cutSelections }
        : undefined;
    for (const pick of filteredHistory) {
      const match = findDraftPickCutInfo(pick, teamCutHistory, liveOverlay);
      if (match) {
        const key = `${pick.id ?? ''}|${pick.year}|${pick.overall}|${pick.draftedPlayer}`;
        map.set(key, match);
      }
    }
    return map;
  }, [activeTab, filteredHistory, teamCutHistory, cutsLoaded, cutsConfig.cutsYear, cutSelections]);

  const cutPickCount = draftHistoryCutMap.size;

  const needsMap = useMemo(() => {
    const map: Record<string, boolean> = {};
    teamNeeds.forEach(n => {
      if (n.status === 'THIN') map[n.pos] = true;
    });
    return map;
  }, [teamNeeds]);

  const depthGroups = useMemo(() => {
    if (!data?.roster) return {} as Record<string, Player[]>;
    const groups = data?.roster?.reduce((acc, p) => {
      // Place player in all eligible position categories (e.g. DE-LB in both DL and LB)
      const slots = [p.offensePos, p.defensePos, p.specialPos].filter((s): s is string => Boolean(s));
      const uniqueCats = new Set<string>();
      slots.forEach(slot => {
        getNormalizedCategories(slot).forEach(cat => uniqueCats.add(cat));
      });
      uniqueCats.forEach(cat => {
        if (!acc[cat]) acc[cat] = [];
        if (!acc[cat].find(existing => existing.identity === p.identity)) {
          acc[cat].push(p);
        }
      });
      return acc;
    }, {} as Record<string, Player[]>);

    // Sort each group by specific position weight then last name
    Object.keys(groups).forEach(cat => {
      groups[cat].sort((a, b) => {
        const posA = (a.pos || a.position || '').split('-')[0].trim().toUpperCase();
        const posB = (b.pos || b.position || '').split('-')[0].trim().toUpperCase();
        
        const weightA = positionWeights[posA] || 99;
        const weightB = positionWeights[posB] || 99;

        if (weightA !== weightB) return weightA - weightB;

        const lastA = (a.last || a.name?.split(' ').pop() || '').toLowerCase();
        const lastB = (b.last || b.name?.split(' ').pop() || '').toLowerCase();
        return lastA.localeCompare(lastB);
      });
    });

    return groups;
  }, [data?.roster]);

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-8 space-y-10 bg-gray-50 min-h-screen text-slate-900 text-left">
      {viewingPlayer && <PlayerCard data={viewingPlayer} onClose={() => setViewingPlayer(null)} />}
      <Toast data={toast} />
      {tradeBlockForm && (
        <TradeBlockFormModal
          player={tradeBlockForm.player}
          asking={tradeBlockForm.asking}
          onAskingChange={(v) => setTradeBlockForm(prev => prev ? { ...prev, asking: v } : null)}
          onConfirm={() => handleConfirmAdd(tradeBlockForm.player, tradeBlockForm.asking)}
          onClose={() => setTradeBlockForm(null)}
        />
      )}
      {removeConfirm && (
        <RemoveConfirmModal
          player={removeConfirm}
          onConfirm={() => handleConfirmRemove(removeConfirm)}
          onClose={() => setRemoveConfirm(null)}
        />
      )}

      <header className="flex flex-col md:flex-row justify-between items-start md:items-end gap-6 border-b border-slate-200 pb-8">
        <div>
          <h1 className="text-6xl font-black italic uppercase tracking-tighter text-slate-900 leading-none">Roster <span className="text-blue-600">Explorer</span></h1>
          <p className="text-[11px] font-black text-slate-400 uppercase tracking-[0.2em] italic mt-3 flex items-center gap-2"><Activity size={14} className="text-emerald-500" /> Personnel Terminal • Season {data?.stats?.currentYear}</p>
        </div>
        <div className="w-full md:w-80"><TeamSelector /></div>
      </header>

      {/* ERROR MESSAGE */}
      {error && !loading && (
        <div className="bg-red-50 border-2 border-red-100 rounded-[2rem] p-8 flex items-center justify-center gap-6">
          <div className="text-center">
            <h3 className="text-lg font-black uppercase italic text-red-900 tracking-tight">Error</h3>
            <p className="text-sm text-red-700 font-bold mt-1">{error}</p>
          </div>
        </div>
      )}

      {/* TEAM STATS STRIP (dots and record restored) */}
      {data?.stats && (
        <div className="bg-slate-900 text-white rounded-[2.5rem] p-8 flex flex-wrap items-center justify-between shadow-2xl border border-slate-800">
          <div className="flex items-center gap-8">
            <div className="w-4 h-4 rounded-full bg-emerald-500 animate-pulse shadow-[0_0_15px_rgba(16,185,129,0.6)]" />
            <div>
              <h2 className="text-4xl font-black uppercase italic tracking-tighter leading-none">{data?.stats?.team} <span className="text-blue-500 not-italic ml-2">{data?.stats?.nickname}</span></h2>
              <div className="flex items-center gap-4 mt-4">
                <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest">COACH: {data?.stats?.coach?.toUpperCase()}</p>
                {data?.coachContact?.email && (
                  <a href={`mailto:${data.coachContact.email}`} className="flex items-center gap-1 text-[10px] font-black text-blue-400 hover:text-blue-300 uppercase tracking-widest transition-colors">
                    <Mail size={12} /> {data.coachContact.email}
                  </a>
                )}
                {data?.coachContact?.mobile && (
                  <p className="flex items-center gap-1 text-[10px] font-black text-slate-400 uppercase tracking-widest"><Phone size={12} /> {formatPhone(data.coachContact.mobile)}</p>
                )}
                <div className="h-4 w-[1px] bg-slate-700" />
                <Link href="/directory" className="flex items-center gap-1 text-[10px] font-black text-slate-400 hover:text-blue-600 uppercase tracking-widest transition-colors">
                  <Users size={12} /> League Directory
                </Link>
                {(rosterStatus.active > (data?.stats?.rosterLimit || 53) || complianceIssues.length > 0) && (
                  <span className="bg-red-600 text-white text-[8px] font-black px-2 py-0.5 rounded animate-pulse shadow-lg shadow-red-500/20">
                    {rosterStatus.active > (data?.stats?.rosterLimit || 53) && complianceIssues.length > 0 
                      ? 'ROSTER VIOLATION' 
                      : rosterStatus.active > (data?.stats?.rosterLimit || 53) 
                        ? 'OVER LIMIT' 
                        : 'NON-COMPLIANT'}
                  </span>
                )}
                <div className="h-4 w-[1px] bg-slate-700" />
                <div className="flex gap-1.5">
                  {recentForm.map((isWin, i) => (
                    <div key={i} className={`w-3 h-3 rounded-full ${isWin ? 'bg-emerald-500' : 'bg-red-500'}`} />
                  ))}
                </div>
                <div className="h-4 w-[1px] bg-slate-700" />
                <div className="flex flex-col gap-1">
                  <p className={`text-[10px] font-black uppercase tracking-widest ${rosterStatus.active > (data?.stats?.rosterLimit || 53) ? 'text-red-500 animate-pulse' : 'text-emerald-400'}`}>
                    ROSTER: {rosterStatus.active} / {data?.stats?.rosterLimit}
                  </p>
                  <div className="w-24 h-1 bg-slate-800 rounded-full overflow-hidden flex">
                    <div 
                      className={`h-full transition-all duration-1000 ${rosterStatus.active > (data?.stats?.rosterLimit || 53) ? 'bg-red-500' : 'bg-emerald-500'}`}
                      style={{ width: `${Math.min(100, (rosterStatus.active / (data?.stats?.rosterLimit || 53)) * 100)}%` }}
                    />
                  </div>
                </div>
                {rosterStatus.ir > 0 && (
                  <p className="text-[9px] font-black text-amber-500 uppercase tracking-widest">+{rosterStatus.ir} IR</p>
                )}
                {rosterStatus.injuryPickups > 0 && (
                  <p className="text-[9px] font-black text-blue-400 uppercase tracking-widest">+{rosterStatus.injuryPickups} INJ</p>
                )}
                </div>
              </div>
            </div>
          <div className="flex gap-4 md:gap-12 pr-6">
            <div className="text-center">
              <p className="text-[10px] font-black text-slate-500 uppercase italic tracking-widest mb-3">Record</p>
              <p className="text-4xl font-black italic tracking-tighter">{data?.stats?.won || 0}-{data?.stats?.lost || 0}</p>
            </div>
            <div className="text-center">
              <p className="text-[10px] font-black text-slate-500 uppercase italic tracking-widest mb-3">Diff</p>
              <p className={`text-4xl font-black italic tracking-tighter ${(data?.stats?.diff || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{data?.stats?.diff || 0}</p>
            </div>
          </div>
        </div>
      )}

      {/* TAB SWITCHER & CUTS TOGGLE */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex bg-white p-1.5 rounded-[1.5rem] shadow-sm border border-slate-200 w-fit">
          <button 
            onClick={() => setActiveTab('ROSTER')}
            className={`px-8 py-3 rounded-xl text-[10px] font-black uppercase transition-all ${activeTab === 'ROSTER' ? 'bg-slate-900 text-white shadow-xl' : 'text-slate-400 hover:text-slate-900'}`}
          >
            Personnel & Depth
          </button>
          <button
            onClick={() => setActiveTab('HISTORY')}
            className={`px-8 py-3 rounded-xl text-[10px] font-black uppercase transition-all ${activeTab === 'HISTORY' ? 'bg-slate-900 text-white shadow-xl' : 'text-slate-400 hover:text-slate-900'}`}
          >
            Draft History
          </button>
          <button
            onClick={() => setActiveTab('STATS')}
            className={`px-8 py-3 rounded-xl text-[10px] font-black uppercase transition-all ${activeTab === 'STATS' ? 'bg-slate-900 text-white shadow-xl' : 'text-slate-400 hover:text-slate-900'}`}
          >
            NFL Stats
          </button>
        </div>
        {(activeTab === 'ROSTER' || activeTab === 'STATS') && status === 'authenticated' && (
          <button
            type="button"
            aria-expanded={showCutsControls}
            onClick={handleToggleShowCuts}
            className={`inline-flex items-center gap-2 min-h-11 px-5 py-2.5 rounded-2xl border text-[10px] font-black uppercase tracking-widest shadow-sm transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              showCutsControls
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            {cutsLoading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Scissors size={14} aria-hidden="true" />}
            {showCutsControls ? 'Hide Cuts' : 'Show Cuts'}
          </button>
        )}
      </div>

      {/* FILTERS */}
      <div className="flex flex-col xl:flex-row gap-6">
        <div className="relative flex-1">
          <Search className="absolute left-6 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
          <input type="text" placeholder={activeTab === 'ROSTER' ? "Filter roster..." : "Search draft history..."} value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full bg-white border border-slate-200 rounded-[1.5rem] py-6 pl-16 pr-8 text-slate-800 font-bold focus:ring-2 focus:ring-blue-500 outline-none transition-all text-lg shadow-sm" />
        </div>
        {activeTab === 'ROSTER' && (
          <div className="flex gap-2">
            <div className="flex bg-white p-2 rounded-[1.5rem] shadow-sm border border-slate-200 gap-2">
              {(['default', 'name', 'pos'] as const).map((s) => (
                <button key={s} onClick={() => setSortBy(s)} className={`px-8 py-4 text-[10px] font-black uppercase rounded-xl transition-all ${sortBy === s ? 'bg-slate-900 text-white shadow-xl' : 'text-slate-400 hover:text-slate-900'}`}>{s}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* COMPLIANCE WARNING BOX */}
      {activeTab === 'ROSTER' && !searchTerm && (rosterStatus.active > (data?.stats?.rosterLimit || 53) || complianceIssues.length > 0) && !loading && (
        <div className="bg-red-50 border-2 border-red-100 rounded-[2rem] p-8 flex items-start gap-6 animate-in fade-in slide-in-from-top-4 duration-500">
          <div className="bg-red-500 p-3 rounded-2xl text-white shadow-lg shadow-red-500/20">
            <ShieldCheck size={24} />
          </div>
          <div className="text-left">
            <h3 className="text-lg font-black uppercase italic text-red-900 tracking-tight">Roster Compliance Warning</h3>
            <p className="text-sm text-red-700 font-bold mt-1">The following requirements are not currently met:</p>
            <div className="flex flex-wrap gap-2 mt-4">
              {rosterStatus.active > (data?.stats?.rosterLimit || 53) && (
                <span className="bg-white border border-red-200 text-red-600 px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest">
                  Roster Size: {data?.roster?.length} / {data?.stats?.rosterLimit}{rosterStatus.ir > 0 ? ` · ${rosterStatus.ir} on IR` : ''}{rosterStatus.injuryPickups > 0 ? ` · ${rosterStatus.injuryPickups} injury pickup` : ''}{(rosterStatus.ir > 0 || rosterStatus.injuryPickups > 0) ? ` · ${rosterStatus.active} active` : ''}
                </span>
              )}
              {complianceIssues.map(issue => (
                <span key={issue.pos} className="bg-white border border-red-200 text-red-600 px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest">
                  {issue.pos}: {issue.current} / {issue.min}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* POSITIONAL DASHBOARD */}
      {activeTab === 'ROSTER' && !searchTerm && !loading && (
        <div className="bg-white rounded-[2.5rem] shadow-xl border border-slate-100 p-8">
            <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em] mb-8 flex items-center gap-2 italic"><GraduationCap size={16} /> Positional Requirements</h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 md:grid-cols-10 gap-3">
              {teamNeeds.map((need) => (
                <div key={need.pos} className={`p-4 rounded-2xl border-2 flex flex-col items-center justify-center ${need.status === 'THIN' ? 'bg-red-50 border-red-200' : 'bg-slate-50 border-slate-100'}`}>
                  <p className="text-[9px] font-black text-slate-400 uppercase mb-2 leading-none">{need.pos}</p>
                  <p className="text-xl font-black italic">{need.current}<span className="text-[11px] text-slate-300 ml-1">{"/"}{need.min}</span></p>
                </div>
              ))}
            </div>
        </div>
      )}

      {/* CUTS SUMMARY BAR */}
      {showCutsControls && data && (activeTab === 'ROSTER' || activeTab === 'STATS') && cutsError && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-700 rounded-2xl p-4 text-sm font-bold">
          {cutsError}
        </div>
      )}
      {data && activeTab === 'ROSTER' && showActiveCuts && (
        <CutsSummaryBar
          cutsYear={cutsConfig.cutsYear}
          counts={cutCounts}
          config={cutsConfig}
          statusFilter={cutStatusFilter}
          onStatusFilterChange={setCutStatusFilter}
          canEdit={canEditCuts}
          isExpired={isCutsExpired}
          saveState={cutsSaveState}
          lockedCount={lockedRosterCount}
        />
      )}

      {/* MAIN CONTENT */}
      {data && activeTab === 'ROSTER' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 pb-20">
          <div className="lg:col-span-8 grid grid-cols-1 md:grid-cols-2 gap-8">
             <RosterSection title="Offense" players={sortedGroups.OFF} accent="bg-slate-800" color="text-blue-600 bg-blue-50" onDetails={handlePlayerDetails} onToggleTradeBlock={handleToggleTradeBlock} canEdit={canEdit} tradeBlock={tradeBlock} detailLoading={detailLoading} showCuts={showActiveCuts} cutSelections={cutSelections} lockedInjuryPickups={lockedInjuryPickups} isCommissioner={isCommissioner} canEditCuts={canEditCuts} onToggleCut={handleCutToggle} />
             <RosterSection title="Defense" players={sortedGroups.DEF} accent="bg-red-900" color="text-red-600 bg-red-50" onDetails={handlePlayerDetails} onToggleTradeBlock={handleToggleTradeBlock} canEdit={canEdit} tradeBlock={tradeBlock} detailLoading={detailLoading} showCuts={showActiveCuts} cutSelections={cutSelections} lockedInjuryPickups={lockedInjuryPickups} isCommissioner={isCommissioner} canEditCuts={canEditCuts} onToggleCut={handleCutToggle} />
          </div>

          <div className="lg:col-span-4 space-y-10">
            <div className="bg-white rounded-[2.5rem] shadow-xl border border-slate-100 overflow-hidden text-left">
              <div className="px-8 py-5 font-black text-white bg-blue-600 uppercase tracking-widest text-[10px]"><span>Schedule</span></div>
              <div className="divide-y divide-slate-50 max-h-[400px] overflow-y-auto custom-scrollbar">
                {data?.schedule?.filter(g => g.year?.toString() === data?.stats?.currentYear).map((game, i, arr) => {
                  const targetIdx = arr.map(g => g.status).lastIndexOf("Final");
                  const teamShort = data?.coachContact?.short?.toUpperCase() || "";
                  const teamName = data?.coachContact?.name?.toUpperCase() || "";
                  
                  const cleanHome = normalize(game.home);
                  const isHome = cleanHome === teamShort || cleanHome === teamName;
                  
                  const isWin = isHome ? (parseInt(String(game.hScore || '0')) > parseInt(String(game.vScore || '0'))) : (parseInt(String(game.vScore || '0')) > parseInt(String(game.hScore || '0')));
                  return (
                    <div key={i} className={`flex items-center justify-between p-6 transition-all ${i === targetIdx ? 'bg-amber-50/50' : 'hover:bg-slate-50'}`}>
                      <div><span className="text-[8px] font-black text-slate-400 uppercase">Week {game.week}</span><p className="text-xs font-black uppercase italic mt-1">{isHome ? 'VS' : 'AT'} {isHome ? game.visitor : game.home}</p></div>
                      <div className={`font-mono text-xs font-black ${game.status === 'Final' ? (isWin ? 'text-emerald-500' : 'text-red-500') : 'text-slate-200'}`}>{game.status === 'Final' ? `${game.hScore}-${game.vScore}` : 'UPCOMING'}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-slate-900 rounded-[2.5rem] shadow-2xl p-8 border border-slate-800 text-left">
              <h3 className="font-black text-white text-[10px] tracking-[0.3em] uppercase mb-8 flex items-center gap-2"><Star size={14} className="text-blue-500" /> Draft Capital</h3>
              <div className="space-y-4 max-h-[400px] overflow-y-auto custom-scrollbar pr-2">
                {data.picks?.map((pick: DraftPick, i: number) => (
                  <div key={i} className="bg-slate-800/40 border border-slate-700/50 p-5 rounded-[1.5rem] flex items-center gap-6">
                    <div className="bg-blue-600 text-white w-14 h-14 rounded-2xl flex flex-col items-center justify-center font-black shrink-0 leading-none"><span className="text-[9px] mb-1 opacity-60 font-black">{pick.year}</span><span className="text-base italic uppercase tracking-tighter">R{pick.round}</span></div>
                    <div className="flex-grow"><p className="text-white font-black text-sm uppercase italic tracking-tighter leading-none mb-1.5">Pick #{pick.overall || 'TBD'}</p><p className="text-[10px] font-bold text-slate-500 uppercase italic leading-none">Origin: <span className="text-blue-400/80">{pick.originalTeam || '—'}</span></p></div>
                  </div>
                ))}
              </div>
            </div>

            <RosterSection title="Special Teams" players={sortedGroups.SPEC} accent="bg-emerald-900" color="text-emerald-600 bg-emerald-50" onDetails={handlePlayerDetails} onToggleTradeBlock={handleToggleTradeBlock} canEdit={canEdit} tradeBlock={tradeBlock} detailLoading={detailLoading} showCuts={showActiveCuts} cutSelections={cutSelections} lockedInjuryPickups={lockedInjuryPickups} isCommissioner={isCommissioner} canEditCuts={canEditCuts} onToggleCut={handleCutToggle} />
          </div>

          {/* TACTICAL DEPTH CHART (Full Width Bottom) */}
          <div className="lg:col-span-12 bg-white rounded-[2.5rem] p-8 border border-slate-100 shadow-sm">
            <h2 className="font-black uppercase tracking-tighter text-xl mb-8 flex items-center gap-2 text-slate-900">
              <span className="w-2 h-8 bg-blue-600 rounded-full"></span>
              Tactical Depth Chart
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              {positionOrder.map(pos => {
                const players = depthGroups[pos] || [];
                if (players.length === 0) return null;

                // Determine if this position belongs to a "Thin" category
                let category = pos;
                if (['LT', 'LG', 'C', 'RG', 'RT', 'OL'].includes(pos)) category = 'OL';
                if (['DE', 'DT', 'NT'].includes(pos)) category = 'DL';
                if (['CB', 'S'].includes(pos)) category = 'DB';
                const isThin = needsMap[category];

                return (
                  <div key={pos} className={`bg-slate-50 rounded-2xl p-4 border transition-all flex flex-col gap-3 ${isThin ? 'border-red-200 bg-red-50/30 ring-1 ring-red-100' : 'border-slate-100'}`}>
                    <div className="flex justify-between items-center border-b border-slate-200 pb-2">
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-black uppercase tracking-widest ${isThin ? 'text-red-400' : 'text-slate-400'}`}>{pos}</span>
                        {isThin && <span className="text-[7px] font-black bg-red-500 text-white px-1 rounded-sm animate-pulse">NEED</span>}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${isThin ? 'text-red-600 bg-red-100' : 'text-blue-600 bg-blue-50'}`}>{players.length}</span>
                      </div>
                    </div>
                    <div className="space-y-2">
                      {players.map((p, idx) => {
                        const isIR = p.team?.toUpperCase().endsWith('-IR');
                        return (
                          <button 
                            key={idx} 
                            onClick={() => handlePlayerDetails(p)}
                            className={`text-[11px] font-bold uppercase w-full text-left hover:text-blue-600 transition-colors flex items-center justify-between gap-1.5 ${isIR ? 'text-slate-400 italic' : 'text-slate-700'}`} 
                            title={p.name || `${p.first} ${p.last}`}
                          >
                            <span className="truncate">
                              {idx + 1}. <span className="text-[9px] text-slate-400 font-black mr-1">[{p.pos || p.position}]</span> {p.name || `${p.first} ${p.last}`} {isIR && <span className="text-[8px] opacity-60">(IR)</span>}
                            </span>
                            {showActiveCuts && (
                              <CutStatusMiniBadge
                                status={resolveEffectiveCutStatus(p, cutSelections, lockOptions)}
                                isInjuryLocked={isPlayerCutLocked(p, lockedInjuryPickups)}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* DRAFT HISTORY CONTENT */}
      {data && activeTab === 'HISTORY' && (
        <div className="bg-white rounded-[2.5rem] shadow-xl border border-slate-100 overflow-hidden pb-20">
          <div className="px-8 py-6 border-b border-slate-100 flex flex-wrap justify-between items-center gap-3 bg-slate-50/50">
              <h2 className="font-black uppercase tracking-tighter text-xl">All-Time Draft Selections</h2>
              <div className="flex items-center gap-2">
                {cutHistoryLoading && (
                  <>
                    <Loader2 size={14} className="animate-spin text-slate-500" aria-hidden="true" />
                    <span className="sr-only">Loading cut history</span>
                  </>
                )}
                {cutPickCount > 0 && (
                  <span className="text-[10px] font-bold px-2.5 py-1 bg-red-50 text-red-700 border border-red-200 rounded-md inline-flex items-center gap-1">
                    <Scissors size={11} aria-hidden="true" /> {cutPickCount} Cut
                  </span>
                )}
                <span className="text-[10px] font-bold px-2 py-1 bg-blue-100 text-blue-700 rounded-md">
                    {filteredHistory.length} Picks
                </span>
              </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white text-[9px] font-black uppercase tracking-[0.2em]">
                  <th className="px-8 py-5">Year</th>
                  <th className="px-8 py-5">Pick</th>
                  <th className="px-8 py-5">Player Selected</th>
                  <th className="px-8 py-5">Original Team</th>
                  <th className="px-8 py-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {filteredHistory.map((pick, i) => {
                  const cutKey = `${pick.id ?? ''}|${pick.year}|${pick.overall}|${pick.draftedPlayer}`;
                  const cutInfo = draftHistoryCutMap.get(cutKey);
                  return (
                    <tr key={i} className="hover:bg-slate-50 transition-colors group">
                      <td className="px-8 py-6 font-bold text-slate-400">{pick.year}</td>
                      <td className="px-8 py-6">
                        <span className="bg-blue-50 text-blue-600 px-3 py-1 rounded-lg font-black italic text-xs">
                          R{pick.round} P{pick.overall}
                        </span>
                      </td>
                      <td className="px-8 py-6">
                        <p className="font-black text-slate-900 uppercase italic tracking-tight text-lg leading-none">{pick.draftedPlayer}</p>
                        <p className="text-[10px] font-bold text-slate-400 uppercase mt-1.5 italic tracking-tighter">{pick.timestamp}</p>
                      </td>
                      <td className="px-8 py-6 text-slate-500 font-bold text-xs uppercase">
                        {pick.originalTeam || 'Own Pick'}
                      </td>
                      <td className="px-8 py-6 whitespace-nowrap">
                        {cutInfo ? (
                          <div className="inline-flex flex-col items-start gap-1">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md border bg-red-50 text-red-700 border-red-200 text-[10px] font-black uppercase tracking-wider">
                              <Scissors size={11} aria-hidden="true" /> Cut
                            </span>
                            {cutInfo.formattedDate && (
                              <span className="text-[10px] font-bold text-slate-600">
                                {cutInfo.formattedDate}
                              </span>
                            )}
                          </div>
                        ) : (
                          <>
                            <span className="sr-only">Not cut</span>
                            <span aria-hidden="true" className="text-slate-500 text-xs font-bold">—</span>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* NFL STATS CONTENT */}
      {activeTab === 'STATS' && selectedTeam && (
        <div className="bg-white rounded-[2.5rem] shadow-xl border border-slate-100 p-8 pb-16">
          <div className="mb-6 border-b border-slate-100 pb-6">
            <h2 className="font-black uppercase tracking-tighter text-xl">NFL Season Stats</h2>
            <p className="text-xs text-slate-400 mt-1">Live from ESPN · Data may be incomplete for players not found by name</p>
          </div>
          <NflStatsTab teamshort={selectedTeam} cuts={nflStatsCutsProps} />
        </div>
      )}
    </div>
  );
}

function RosterSection({
  title,
  players,
  accent,
  color,
  onDetails,
  onToggleTradeBlock,
  canEdit,
  tradeBlock,
  detailLoading,
  showCuts,
  cutSelections,
  lockedInjuryPickups,
  isCommissioner,
  canEditCuts,
  onToggleCut,
}: {
  title: string;
  players: RosterPlayer[];
  accent: string;
  color: string;
  onDetails: (p: Player) => void;
  onToggleTradeBlock: (p: Player) => void;
  canEdit: boolean;
  tradeBlock: Set<string>;
  detailLoading?: string | null;
  showCuts: boolean;
  cutSelections: Record<string, CutStatus>;
  lockedInjuryPickups: Set<string>;
  isCommissioner: boolean;
  canEditCuts: boolean;
  onToggleCut: (playerIdentity: string, status: CutStatus) => void;
}) {
  const avgAge = useMemo(() => {
    const playersWithAge = players.filter(p => p.core?.age || p.age);
    if (playersWithAge.length === 0) return 0;
    const total = playersWithAge.reduce((sum, p) => sum + Number(p.core?.age || p.age || 0), 0);
    return (total / playersWithAge.length).toFixed(1);
  }, [players]);

  return (
    <div className="bg-white rounded-[2.5rem] shadow-xl border border-slate-100 overflow-hidden text-left h-fit">
      <div className={`px-8 py-5 font-black text-white ${accent} flex justify-between items-center uppercase tracking-widest text-[10px]`}>
        <span>{title}</span>
        <div className="flex items-center gap-4">
          {Number(avgAge) > 0 && (
            <span className="text-white/40">AVG AGE: <span className="text-white">{avgAge}</span></span>
          )}
          <span className="bg-white/20 px-3 py-1 rounded-lg italic">{players.length}</span>
        </div>
      </div>
      <div className="divide-y divide-slate-50">
        {players.length === 0 && (
          <p className="p-6 text-center text-xs font-semibold text-slate-400">No players match current filters.</p>
        )}
        {players.map((p: RosterPlayer, i: number) => {
          const isOnBlock = tradeBlock.has(p.identity);
          const cutId = getCutPlayerIdentity(p);
          const isLocked = showCuts && isPlayerCutLocked(p, lockedInjuryPickups);
          const cutStatus = resolveEffectiveCutStatus(p, cutSelections, {
            lockedIdentities: lockedInjuryPickups,
            allowLockedOverrides: isCommissioner,
          });
          return (
            <div key={p.identity || i} className="group flex flex-col gap-3 p-5 hover:bg-slate-50 transition-all">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-4 min-w-0">
                  <span className={`shrink-0 font-mono text-[9px] font-black ${color} w-10 h-10 flex items-center justify-center rounded-xl uppercase italic shadow-inner`}>{p.pos}</span>
                  {p.espnId && /^\d+$/.test(p.espnId) && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`https://a.espncdn.com/i/headshots/nfl/players/full/${p.espnId}.png`}
                      alt={p.name || ''}
                      className="w-7 h-7 rounded-full object-cover bg-slate-100 flex-shrink-0"
                      onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                    />
                  )}
                  <div className="min-w-0">
                    <a href={`https://www.google.com/search?q=${encodeURIComponent(p.name || '')}`} target="_blank" rel="noopener noreferrer" className="text-sm font-black text-slate-900 uppercase italic tracking-tighter leading-none hover:text-blue-600 min-w-0 flex items-center gap-2">
                      <span className="truncate">{p.name}</span>
                      {p.isIR && <span className="shrink-0 text-[9px] font-black bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-md border border-amber-200 not-italic tracking-widest">IR</span>}
                      {isLocked && <span title="Picked up for injury after the FA deadline — returns to Free Agency when healed" className="shrink-0 text-[9px] font-black bg-teal-50 text-teal-800 px-1.5 py-0.5 rounded-md border border-teal-200 not-italic tracking-widest">INJ</span>}
                    </a>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-[9px] font-black text-slate-300 uppercase tracking-widest">Age {p.core?.age || p.age || '??'}</span>
                      {(() => {
                        const pos = (p.pos || '').toUpperCase();
                        // Fall back to offensePos when position column is missing
                        const effectivePos = (pos && pos !== '??')
                          ? pos
                          : (p.offensePos || '').toUpperCase();
                        const posParts = effectivePos.split(/[-/]/).map(s => s.trim());
                        const isOL = posParts.some(part => ['C', 'G', 'OT', 'OG', 'T', 'OL'].includes(part));
                        const isSkill = posParts.some(part => ['WR', 'TE', 'RB', 'HB', 'FB'].includes(part));
                        const olRating = (() => {
                          const run = Number((p as {run?: string}).run ?? 0);
                          const pass = Number((p as {pass?: string}).pass ?? 0);
                          if (run > 0 && pass > 0) return ((run + pass) / 2).toFixed(1);
                          if (run > 0) return run.toFixed(1);
                          if (pass > 0) return pass.toFixed(1);
                          if (p.overall && Number(p.overall) > 0) return (Number(p.overall) / 2).toFixed(1);
                          return null;
                        })();
                        const salaryVal = (p as {salary?: string | null}).salary;
                        const ovrVal = isSkill
                          ? (salaryVal && salaryVal !== '0' ? `$${salaryVal}` : null)
                          : isOL
                            ? olRating
                            : (p.overall || null);
                        return ovrVal ? <span className="text-[9px] font-black text-blue-400 uppercase tracking-widest">{isSkill ? ovrVal : `OVR ${ovrVal}`}</span> : null;
                      })()}
                    </div>
                  </div>
                </div>
                <div className="flex items-center shrink-0">
                  {canEdit && (
                    <button
                      onClick={() => onToggleTradeBlock(p)}
                      className={`flex-shrink-0 ml-2 flex items-center justify-center w-11 h-11 rounded-xl active:scale-95 transition-all shadow-sm font-black text-xs ${
                        isOnBlock
                          ? 'bg-green-600 text-white'
                          : 'bg-slate-100 text-slate-400 group-hover:bg-green-600 group-hover:text-white'
                      }`}
                      title={isOnBlock ? "Remove from Trade Block" : "Post to Trade Block"}
                    >
                      TB
                    </button>
                  )}
                  <button onClick={() => onDetails(p)} disabled={detailLoading === p.identity} aria-label={`Player details for ${p.name || 'player'}`} className="flex-shrink-0 ml-2 flex items-center justify-center w-11 h-11 rounded-xl bg-slate-100 text-slate-400 group-hover:bg-blue-600 group-hover:text-white active:scale-95 transition-all shadow-sm disabled:opacity-60">
                    {detailLoading === p.identity ? <Loader2 size={18} className="animate-spin" /> : <ChevronRight size={20} />}
                  </button>
                </div>
              </div>
              {showCuts && (
                <div className="pt-1 border-t border-slate-100/80">
                  <CutStatusToggle
                    status={cutStatus}
                    canEdit={canEditCuts}
                    playerName={p.name || ''}
                    isInjuryLocked={isLocked}
                    allowOverride={isCommissioner}
                    onSelect={(next) => onToggleCut(cutId, next)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Toast({ data }: { data: { message: string; type: 'success' | 'error' } | null }) {
  if (!data) return null;
  return (
    <div
      role={data.type === 'error' ? 'alert' : 'status'}
      className={`fixed bottom-8 left-1/2 -translate-x-1/2 z-[300] px-6 py-4 rounded-2xl font-black text-[11px] uppercase tracking-widest shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-300 max-w-[calc(100vw-2rem)] text-center whitespace-normal ${data.type === 'success' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}
    >
      {data.message}
    </div>
  );
}

function TradeBlockFormModal({ player, asking, onAskingChange, onConfirm, onClose }: {
  player: Player; asking: string; onAskingChange: (v: string) => void; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-[2.5rem] shadow-2xl w-full max-w-sm p-8 space-y-6">
        <div className="flex justify-between items-start">
          <div>
            <h3 className="text-2xl font-black uppercase italic tracking-tighter">Post to Trade Block</h3>
            <p className="text-[11px] font-black text-blue-600 uppercase tracking-widest mt-1">{player.name}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-900 transition-colors"><X size={24} /></button>
        </div>
        <div className="space-y-2">
          <label className="text-[9px] font-black uppercase text-slate-400 tracking-widest">Asking Terms (optional)</label>
          <input autoFocus type="text" placeholder="e.g. 1st round pick, WR..." value={asking}
            onChange={(e) => onAskingChange(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onConfirm()}
            className="w-full p-4 bg-slate-50 border-none rounded-2xl font-bold text-slate-900 focus:ring-2 focus:ring-blue-500 outline-none" />
        </div>
        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-500 font-black text-[10px] uppercase tracking-widest hover:bg-slate-200 transition-all">Cancel</button>
          <button onClick={onConfirm} className="flex-1 py-4 rounded-2xl bg-blue-600 text-white font-black text-[10px] uppercase tracking-widest hover:bg-blue-700 transition-all shadow-lg shadow-blue-500/30 flex items-center justify-center gap-2">
            <ShoppingCart size={14} /> Post
          </button>
        </div>
      </div>
    </div>
  );
}

function RemoveConfirmModal({ player, onConfirm, onClose }: { player: Player; onConfirm: () => void; onClose: () => void; }) {
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-[2.5rem] shadow-2xl w-full max-w-sm p-8 space-y-6 text-center">
        <div>
          <p className="text-xl font-black uppercase italic tracking-tight">Remove from Trade Block?</p>
          <p className="text-[11px] font-black text-blue-600 uppercase tracking-widest mt-2">{player.name}</p>
        </div>
        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-500 font-black text-[10px] uppercase tracking-widest hover:bg-slate-200 transition-all">Cancel</button>
          <button onClick={onConfirm} className="flex-1 py-4 rounded-2xl bg-red-600 text-white font-black text-[10px] uppercase tracking-widest hover:bg-red-700 transition-all shadow-lg shadow-red-500/30">Remove</button>
        </div>
      </div>
    </div>
  );
}