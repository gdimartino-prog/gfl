'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import PlayerCard from '@/components/PlayerCard';
import TeamSelector from '@/components/TeamSelector';
import { useTeam } from '@/context/TeamContext';
import { useSession } from "next-auth/react";
import {
  Clock,
  Lock,
  Search,
  UserCheck,
  Scissors,
  RotateCw
} from 'lucide-react';
import { Team, Player } from '@/types';
import StatCard from './StatCard';
import {
  CutStatus,
  CutsConfig,
  OrphanedCutEntry,
  buildCutsPostPayload,
  getCutPlayerIdentity,
  isPlayerCutLocked,
  mergeCutsWithRoster,
  normalizeCutStatus,
  resolveEffectiveCutStatus,
  validateAndApplyCutToggle,
} from '@/lib/cutSelections';

interface GroupStats {
  avgAge: string | number;
  posMap: Record<string, number>;
  count: number;
}

interface TeamSummary {
  protected: number;
  pullback: number;
  lastUpdated: string;
}

interface Config {
  cuts_year: string;
  draft_year: string;
  protected: number;
  pullback: number;
  cuts_due_date: string;
}

function CountdownTimer({ dueDate }: { dueDate: string }) {
  const [timeLeft, setTimeLeft] = useState<string>('');
  const [isPast, setIsPast] = useState(false);

  useEffect(() => {
    if (!dueDate) return;
    const target = new Date(dueDate).getTime();
    const interval = setInterval(() => {
      const now = new Date().getTime();
      const distance = target - now;
      if (distance < 0) {
        setTimeLeft("EXPIRED");
        setIsPast(true);
        clearInterval(interval);
        return;
      }
      const days = Math.floor(distance / (1000 * 60 * 60 * 24));
      const hours = Math.floor((distance % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
      const minutes = Math.floor((distance % (1000 * 60 * 60)) / (1000 * 60));
      setTimeLeft(`${days}D ${hours}H ${minutes}M`);
    }, 1000);
    return () => clearInterval(interval);
  }, [dueDate]);

  return (
    <div className="flex flex-col items-end">
      <div className="flex items-center gap-2 text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">
        <Clock size={12} /> Deadline
      </div>
      <span className={`text-2xl font-black tabular-nums tracking-tighter italic ${isPast ? 'text-red-500' : 'text-amber-500'}`}>
        {timeLeft || "SYNCING..."}
      </span>
    </div>
  );
}

export default function CutsClient() {
  const { data: session, status } = useSession();
  const [teams, setTeams] = useState<Team[]>([]);
  const { selectedTeam, setSelectedTeam } = useTeam();

  const [roster, setRoster] = useState<Player[]>([]);
  const [initialSelections, setInitialSelections] = useState<Record<string, CutStatus>>({});
  const [selections, setSelections] = useState<Record<string, CutStatus>>({});
  const [orphanedPlayers, setOrphanedPlayers] = useState<OrphanedCutEntry[]>([]);
  const [lockedInjuryPickups, setLockedInjuryPickups] = useState<Set<string>>(() => new Set());
  const [serverIsPrivileged, setServerIsPrivileged] = useState<boolean | null>(null);
  const [summary, setSummary] = useState<Record<string, TeamSummary>>({});
  const [config, setConfig] = useState<Config>({ cuts_year: '', draft_year: '', protected: 30, pullback: 8, cuts_due_date: '' });
  const [viewYear, setViewYear] = useState<string>('');
  const [availableYears, setAvailableYears] = useState<string[]>([]);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'protected' | 'pullback' | 'cut'>('all');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [viewingPlayer, setViewingPlayer] = useState<Player | null>(null);

  const hasSynced = useRef(false);
  const rosterHeaderRef = useRef<HTMLDivElement>(null);

  const userRole = (session?.user as { role?: string })?.role;
  const isCommissioner = serverIsPrivileged ?? (userRole === "admin" || userRole === "superuser");
  const userTeamId = (session?.user as { id?: string })?.id;

  const isCurrentYear = viewYear === config.cuts_year;
  const canEdit = isCurrentYear && (isCommissioner || (selectedTeam === userTeamId));

  const isExpired = useMemo(() => {
    if (!isCurrentYear || !config?.cuts_due_date) return false;
    return new Date().getTime() > new Date(config.cuts_due_date).getTime();
  }, [isCurrentYear, config?.cuts_due_date]);


  useEffect(() => {
    if (status === "authenticated" && userTeamId && !hasSynced.current) {
      setSelectedTeam(userTeamId);
      hasSynced.current = true;
    }
  }, [status, userTeamId, setSelectedTeam]);

  useEffect(() => {
    async function init() {
      try {
        setLoading(true);
        const rulesRes = await fetch('/api/rules');
        const rulesArr = await rulesRes.json();
        const newCfg: Config = { protected: 30, pullback: 8, cuts_year: '', draft_year: '', cuts_due_date: '' };

        if (Array.isArray(rulesArr)) {
          rulesArr.forEach((r: { setting: string; value: string }) => {
            const s = r.setting;
            if (s === 'limit_protected' || s === 'protected') newCfg.protected = parseInt(r.value);
            else if (s === 'limit_pullback' || s === 'pullback') newCfg.pullback = parseInt(r.value);
            else if (s === 'cuts_year') newCfg.cuts_year = r.value;
            else if (s === 'draft_year') newCfg.draft_year = r.value;
            else if (s === 'cuts_due_date') newCfg.cuts_due_date = r.value;
          });
        }
        setConfig(newCfg);
        const currentYear = newCfg.cuts_year || newCfg.draft_year || '';
        setViewYear(currentYear);

        const [tRes, yRes] = await Promise.all([
          fetch('/api/teams').then(r => r.json()),
          fetch('/api/cuts?yearsOnly=true').then(r => r.json()),
        ]);
        setTeams([...tRes].sort((a: Team, b: Team) => (a.name || '').localeCompare(b.name || '')));
        // Always include current year even if no cuts submitted yet; sort descending
        const fetchedYears: string[] = yRes.years || [];
        if (currentYear && !fetchedYears.includes(currentYear)) fetchedYears.push(currentYear);
        setAvailableYears(fetchedYears.sort((a, b) => parseInt(b) - parseInt(a)));
      } catch (e) { console.error(e); } finally { setLoading(false); }
    }
    init();
  }, []);

  // Fetch summary whenever viewYear changes
  useEffect(() => {
    if (!viewYear) return;
    fetch(`/api/cuts?year=${viewYear}`)
      .then(r => r.json())
      .then(d => setSummary(d.summary || {}))
      .catch(console.error);
  }, [viewYear]);

  useEffect(() => {
    if (!selectedTeam || !viewYear || status === 'loading') return;
    async function loadTeam() {
      try {
        if (isCurrentYear) {
          // Current year: load live roster + apply cuts with age-change fallback and injury locks
          const [pRes, cRes] = await Promise.all([
            fetch(`/api/players?team=${selectedTeam}`).then(r => r.json()),
            fetch(`/api/cuts?team=${selectedTeam}&year=${viewYear}`).then(r => r.json())
          ]);

          const processedRoster: Player[] = pRes.map((p: Player) => ({
            ...p,
            identity: getCutPlayerIdentity(p),
          }));

          const lockedSet = new Set<string>(
            Array.isArray(cRes.lockedInjuryPickups)
              ? cRes.lockedInjuryPickups.map((s: string) => String(s).trim().toLowerCase()).filter(Boolean)
              : [],
          );
          const merged = mergeCutsWithRoster(processedRoster, cRes.selections || {}, {
            lockedIdentities: lockedSet,
          });

          setServerIsPrivileged(typeof cRes.isPrivileged === 'boolean' ? cRes.isPrivileged : null);
          setLockedInjuryPickups(lockedSet);
          setInitialSelections(merged.selections);
          setOrphanedPlayers(merged.orphanedPlayers);
          setRoster(processedRoster.sort((a: Player, b: Player) => (a.last || '').localeCompare(b.last || '')));
          setSelections(merged.selections);
        } else {
          // Past year: reconstruct read-only roster from cuts table entries
          const cRes = await fetch(`/api/cuts?team=${selectedTeam}&year=${viewYear}`, { cache: 'no-store' }).then(r => r.json());
          const cutsData: Record<string, string> = cRes.selections || {};

          // Build pseudo-roster from cuts identity keys
          const pseudoRoster: Player[] = Object.entries(cutsData).map(([id]) => {
            const parts = id.split('|');
            return {
              identity: id,
              first: parts[0] ? parts[0].charAt(0).toUpperCase() + parts[0].slice(1) : '',
              last: parts[1] ? parts[1].charAt(0).toUpperCase() + parts[1].slice(1) : '',
              age: parts[2] ? parseInt(parts[2]) || null : null,
              offense: parts[3] ? parts[3].toUpperCase() : null,
              defense: parts[4] ? parts[4].toUpperCase() : null,
              special: parts[5] ? parts[5].toUpperCase() : null,
            } as Player;
          });

          const normalizedHist: Record<string, CutStatus> = {};
          for (const [id, st] of Object.entries(cutsData)) {
            normalizedHist[id.trim().toLowerCase()] = normalizeCutStatus(st);
          }

          setServerIsPrivileged(typeof cRes.isPrivileged === 'boolean' ? cRes.isPrivileged : null);
          setLockedInjuryPickups(new Set());
          setOrphanedPlayers([]);
          setInitialSelections(normalizedHist);
          setSelections(normalizedHist);
          setRoster(pseudoRoster.sort((a, b) => (a.last || '').localeCompare(b.last || '')));
        }
      } catch (e) { console.error(e); }
    }
    loadTeam();
  }, [selectedTeam, viewYear, isCurrentYear, status, userRole]);

  const cutsConfigObj = useMemo<CutsConfig>(() => ({
    cutsYear: config.cuts_year || config.draft_year,
    protectedLimit: config.protected,
    pullbackLimit: config.pullback,
    cutsDueDate: config.cuts_due_date,
  }), [config]);

  const lockOptions = useMemo(() => ({
    lockedIdentities: isCurrentYear ? lockedInjuryPickups : null,
  }), [isCurrentYear, lockedInjuryPickups]);

  const lockedRosterCount = useMemo(() => {
    if (!isCurrentYear || lockedInjuryPickups.size === 0) return 0;
    return roster.filter(p => isPlayerCutLocked(p, lockedInjuryPickups)).length;
  }, [isCurrentYear, roster, lockedInjuryPickups]);

  const stats = useMemo(() => {
    const getStats = (type: CutStatus): GroupStats => {
      const rosterList = roster.filter(p => resolveEffectiveCutStatus(p, selections, lockOptions) === type);
      const orphanedList = orphanedPlayers.filter(p => p.status === type);
      const totalAge = rosterList.reduce((sum, p) => sum + (p.age || 0), 0);
      const posMap: Record<string, number> = {};
      rosterList.forEach(p => {
        const pos = p.offense || p.defense || p.special || 'UNK';
        posMap[pos] = (posMap[pos] || 0) + 1;
      });
      return {
        count: rosterList.length + orphanedList.length,
        avgAge: rosterList.length ? (totalAge / rosterList.length).toFixed(1) : 0,
        posMap
      };
    };
    return {
      protected: getStats('protected'),
      pullback: getStats('pullback'),
      cut: getStats('cut')
    };
  }, [roster, selections, orphanedPlayers, lockOptions]);

  const save = useCallback(async (isAutoSave = false) => {
    if (isExpired || !canEdit) return;
    setSaving(true);
    try {
      const combined = buildCutsPostPayload(roster, selections, orphanedPlayers, lockOptions);
      const res = await fetch('/api/cuts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ team: selectedTeam, year: config.cuts_year, selections: combined })
      });
      if (res.ok) {
        const sRes = await fetch(`/api/cuts?year=${config.cuts_year}`, { cache: 'no-store' }).then(r => r.json());
        setSummary(sRes.summary || {});
        setInitialSelections(selections);
        if (!isAutoSave) {
          alert("Roster changes saved to secure database.");
        }
      } else {
        const err = await res.json().catch(() => ({}));
        if (!isAutoSave) alert(err.error || "Error saving cuts.");
      }
    } catch {
      if (!isAutoSave) alert("Error saving cuts.");
    } finally { setSaving(false); }
  }, [isExpired, canEdit, roster, orphanedPlayers, selections, lockOptions, selectedTeam, config.cuts_year]);

  useEffect(() => {
    const hasChanged = JSON.stringify(selections) !== JSON.stringify(initialSelections);
    if (!hasChanged || (Object.keys(selections).length === 0 && Object.keys(initialSelections).length === 0)) return;

    const handler = setTimeout(() => save(true), 2000);
    return () => clearTimeout(handler);
  }, [selections, initialSelections, save]);

  const handleToggle = (id: string, s: CutStatus) => {
    if (isExpired || !canEdit) return;
    const res = validateAndApplyCutToggle({
      roster,
      selections,
      orphanedPlayers,
      config: cutsConfigObj,
      playerIdentity: id,
      targetStatus: s,
      lockedIdentities: isCurrentYear ? lockedInjuryPickups : null,
    });
    if (!res.ok) {
      alert(res.error);
      return;
    }
    setSelections(res.nextSelections);
  };

  const fetchPlayerDetails = async (id: string) => {
    try {
      const r = await fetch(`/api/players/details/${encodeURIComponent(id)}`);
      if (r.ok) setViewingPlayer(await r.json());
      else alert("Could not load stats.");
    } catch { alert("Network error."); }
  };

  if (loading) return (
    <div className="flex items-center justify-center min-h-screen bg-gray-50 font-black text-slate-300 animate-pulse uppercase tracking-[0.3em] text-sm italic">
      Synchronizing Compliance Database...
    </div>
  );

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-8 space-y-10 bg-gray-50 min-h-screen text-slate-900">

      {/* COMPLIANCE MONITOR */}
      <div className="bg-slate-900 rounded-[2.5rem] p-8 md:p-12 shadow-2xl border border-slate-800">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-10 gap-6 text-left">
          <div>
            <h2 className="text-blue-500 text-[10px] font-black uppercase tracking-[0.4em] flex items-center gap-3">
              <span className="w-2 h-2 bg-blue-500 rounded-full animate-pulse shadow-[0_0_10px_rgba(59,130,246,0.5)]"></span>
              League Compliance Monitor — {viewYear}
              {!isCurrentYear && <span className="ml-2 bg-amber-500/20 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded-full text-[8px]">HISTORICAL</span>}
            </h2>
            <p className="text-slate-500 text-[10px] font-bold uppercase tracking-widest mt-2">Active Roster Verification</p>
          </div>
          <div className="flex items-center gap-4">
            {availableYears.length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Season</span>
                <select
                  value={viewYear}
                  onChange={e => { setViewYear(e.target.value); setRoster([]); setSelections({}); }}
                  className="bg-slate-800 border border-slate-700 text-white text-[10px] font-black rounded-xl px-3 py-1.5 focus:ring-2 focus:ring-blue-500 uppercase"
                >
                  {availableYears.map(y => (
                    <option key={y} value={y}>{y}{y === config.cuts_year ? ' (Current)' : ''}</option>
                  ))}
                </select>
              </div>
            )}
            {isCurrentYear && config?.cuts_due_date && <CountdownTimer dueDate={config.cuts_due_date} />}
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
          {teams.map(t => {
            const s = summary[t.short] || { protected: 0, pullback: 0 };
            const isComplete = s.protected === config.protected && s.pullback === config.pullback;
            const isSelected = selectedTeam === t.short;
            return (
              <div
                key={t.short}
                onClick={() => { setSelectedTeam(t.short); rosterHeaderRef.current?.scrollIntoView({ behavior: 'smooth' }); }}
                className={`p-4 rounded-2xl border-2 transition-all cursor-pointer group text-left ${
                  isSelected ? 'bg-blue-600/20 border-blue-500' :
                  isComplete ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-slate-800/40 border-slate-800 hover:border-slate-700'
                }`}
              >
                <p className={`text-[10px] font-black uppercase truncate mb-3 ${isSelected ? 'text-blue-400' : isComplete ? 'text-emerald-400' : 'text-slate-500'}`}>{t.name}</p>
                <div className="space-y-1 text-[9px] font-black text-slate-600 uppercase">
                  <div className="flex justify-between"><span>PROT</span><span className={isComplete ? 'text-emerald-400' : 'text-slate-300'}>{s.protected}</span></div>
                  <div className="flex justify-between"><span>PULL</span><span className={isComplete ? 'text-emerald-400' : 'text-slate-300'}>{s.pullback}</span></div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* HEADER SECTION */}
      <div ref={rosterHeaderRef} className="flex flex-col md:flex-row justify-between items-start md:items-end gap-6 border-b border-slate-200 pb-8 text-left">
        <div className="space-y-1">
          <h1 className="text-6xl font-black italic uppercase tracking-tighter text-slate-900 leading-none">
            Roster <span className="text-blue-600">Cuts</span>
          </h1>
          <p className="text-[11px] font-black text-slate-400 uppercase tracking-[0.2em] italic mt-2 flex items-center gap-2">
            <Scissors size={14} className="text-red-500" />
            {isCurrentYear ? 'Authorized Personnel Only • Submission Portal' : 'Historical Record • Read Only'}
            {viewYear ? ` • Season ${viewYear}` : ''}
          </p>
        </div>
        <div className="w-full md:w-96">
          <TeamSelector />
        </div>
      </div>

      {selectedTeam && (
        <div className="space-y-10 pb-20">
          {/* STAT CARDS */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <StatCard title="Protected" stats={stats.protected} color="text-emerald-500" border="border-emerald-500" icon={<UserCheck size={20}/>}/>
            <StatCard title="Pullback" stats={stats.pullback} color="text-blue-500" border="border-blue-500" icon={<RotateCw size={20}/>}/>
            <StatCard title="Released" stats={stats.cut} color="text-red-500" border="border-red-500" icon={<Scissors size={20}/>}/>
          </div>

          {/* STICKY CONTROL PANEL */}
          <div className="sticky top-6 z-50 bg-slate-900 shadow-2xl p-6 rounded-[2.5rem] flex flex-col md:flex-row justify-between items-center px-10 border border-slate-800 gap-8">
            <div className="flex gap-12">
              <div className="text-left">
                <p className="text-[9px] text-slate-500 font-black uppercase tracking-widest mb-1">Protected Capacity</p>
                <p className={`text-4xl font-black italic tracking-tighter ${stats?.protected?.count === config?.protected ? 'text-emerald-400' : 'text-white'}`}>
                  {stats?.protected?.count || 0}<span className="text-slate-600 text-lg italic ml-2">/ {config?.protected || 30}</span>
                </p>
              </div>
              <div className="text-left">
                <p className="text-[9px] text-slate-500 font-black uppercase tracking-widest mb-1">Pullback Capacity</p>
                <p className={`text-4xl font-black italic tracking-tighter ${stats?.pullback?.count === config?.pullback ? 'text-blue-400' : 'text-white'}`}>
                  {stats?.pullback?.count || 0}<span className="text-slate-600 text-lg italic ml-2">/ {config?.pullback || 8}</span>
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-2 flex-1 max-w-lg w-full">
              <div className="relative">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={16} />
                <input type="text" placeholder="Filter roster..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full bg-slate-800 border-none rounded-2xl px-12 py-4 text-white font-bold text-sm focus:ring-2 focus:ring-blue-500" />
              </div>
              <div className="flex gap-2">
                {([
                  { key: 'all',       label: 'All' },
                  { key: 'protected', label: 'Protected' },
                  { key: 'pullback',  label: 'Pullback' },
                  { key: 'cut',       label: 'Released' },
                ] as const).map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={`flex-1 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-widest transition-all ${
                      statusFilter === key
                        ? key === 'protected' ? 'bg-emerald-500 text-white'
                        : key === 'pullback'  ? 'bg-blue-500 text-white'
                        : key === 'cut'       ? 'bg-red-500 text-white'
                        : 'bg-white text-slate-900'
                        : 'bg-slate-800 text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <button
              onClick={() => save(false)}
              disabled={saving || isExpired || !canEdit}
              className={`px-12 py-5 rounded-2xl font-black uppercase text-[10px] tracking-widest transition-all shadow-xl active:scale-95 ${ (isExpired || !canEdit) ? 'bg-slate-800 text-slate-600 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-500 text-white'}`}
            >
              {!isCurrentYear ? `${viewYear} Archive` : !canEdit ? 'Scouting Access Only' : isExpired ? 'Deadline Passed' : saving ? 'Syncing...' : 'Submit Roster Cut List'}
            </button>
          </div>

          {/* INJURY PICKUP LOCK CALLOUT */}
          {isCurrentYear && lockedRosterCount > 0 && (
            <div className="bg-teal-50 border border-teal-200 rounded-2xl px-6 py-4 flex items-start gap-3 text-left text-teal-900">
              <Lock size={16} className="text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-xs font-bold leading-relaxed">
                {lockedRosterCount} injury pickup{lockedRosterCount === 1 ? ' is' : 's are'} locked at Release — {lockedRosterCount === 1 ? 'this player must return' : 'they must return'} to Free Agency when healed and cannot be marked as Protected or Pullback.
              </p>
            </div>
          )}

          {/* ROSTER LIST */}
          <div className="grid grid-cols-1 gap-4">
            {roster.filter(p => {
              if (!`${p.first} ${p.last}`.toLowerCase().includes(searchTerm.toLowerCase())) return false;
              if (statusFilter !== 'all' && resolveEffectiveCutStatus(p, selections, lockOptions) !== statusFilter) return false;
              return true;
            }).map((p) => {
              const isLocked = isCurrentYear && isPlayerCutLocked(p, lockedInjuryPickups);
              const s = resolveEffectiveCutStatus(p, selections, lockOptions);
              return (
                <div key={p.identity} className="bg-white p-6 rounded-[2rem] shadow-sm border border-slate-100 flex flex-col sm:flex-row justify-between items-center group hover:shadow-xl transition-all gap-6">
                  <div className="text-left flex-1">
                    <div className="flex items-center gap-4">
                      {p.espnId && /^\d+$/.test(p.espnId) && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`https://a.espncdn.com/i/headshots/nfl/players/full/${p.espnId}.png`}
                          alt={`${p.first} ${p.last}`}
                          className="w-7 h-7 rounded-full object-cover bg-slate-100 flex-shrink-0"
                          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                        />
                      )}
                      <h3 onClick={() => window.open(`https://www.google.com/search?q=${encodeURIComponent(p.first + ' ' + p.last)}`, '_blank')} className="font-black text-2xl text-slate-800 uppercase italic tracking-tighter leading-none cursor-pointer hover:text-blue-600 transition-all">{p.first} {p.last}</h3>
                      <button onClick={() => fetchPlayerDetails(p.identity)} className="bg-slate-50 text-slate-400 text-[8px] font-black px-3 py-1 rounded-full uppercase tracking-widest hover:bg-blue-600 hover:text-white transition-all italic">Stats Terminal</button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 mt-3">
                      <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-3 py-1 rounded-lg uppercase tracking-widest">{p.offense || p.defense || p.special || 'UNK'}</span>
                      <span className="text-[10px] font-black text-slate-300 uppercase italic">Age {p.age}</span>
                      {isLocked && (
                        <span
                          title="Injury pickup — locked at Release and must be returned to Free Agency when healed"
                          className="inline-flex items-center gap-1 text-[10px] font-black text-teal-800 bg-teal-50 border border-teal-200 px-2.5 py-1 rounded-lg uppercase tracking-wider"
                        >
                          <Lock size={11} aria-hidden="true" />
                          Injury Pickup · Returns to FA
                        </span>
                      )}
                    </div>
                  </div>
                  <div className={`flex gap-3 w-full sm:w-auto ${!canEdit && !isLocked ? 'pointer-events-none grayscale opacity-30' : ''}`}>
                    <StatusBtn
                      label="Protect"
                      active={isLocked ? false : s === 'protected'}
                      color="bg-emerald-500"
                      onClick={() => handleToggle(p.identity, 'protected')}
                      locked={isLocked}
                      title={isLocked ? 'Injury pickup — locked at Release (returns to FA when healed)' : undefined}
                    />
                    <StatusBtn
                      label="Pullback"
                      active={isLocked ? false : s === 'pullback'}
                      color="bg-blue-500"
                      onClick={() => handleToggle(p.identity, 'pullback')}
                      locked={isLocked}
                      title={isLocked ? 'Injury pickup — locked at Release (returns to FA when healed)' : undefined}
                    />
                    <StatusBtn
                      label="Release"
                      active={isLocked ? true : s === 'cut'}
                      color="bg-red-500"
                      onClick={() => handleToggle(p.identity, 'cut')}
                      isCutType
                      locked={isLocked}
                      title={isLocked ? 'Injury pickup — locked at Release (returns to FA when healed)' : undefined}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {viewingPlayer && <PlayerCard data={viewingPlayer} onClose={() => setViewingPlayer(null)} />}
    </div>
  );
}

function StatusBtn({
  label,
  active,
  color,
  onClick,
  isCutType,
  disabled = false,
  locked = false,
  title,
}: {
  label: string;
  active: boolean;
  color: string;
  onClick: () => void;
  isCutType?: boolean;
  disabled?: boolean;
  locked?: boolean;
  title?: string;
}) {
  const base = "flex-1 sm:flex-none px-8 py-4 rounded-2xl text-[10px] font-black uppercase tracking-widest border-2 transition-all min-w-[125px] italic shadow-sm inline-flex items-center justify-center gap-1.5";
  if (locked) {
    return (
      <button
        type="button"
        disabled
        title={title}
        aria-pressed={active}
        className={`${base} ${active ? `${color} opacity-85 text-white border-transparent shadow-md` : 'bg-slate-50 text-slate-400 border-slate-100 opacity-50'} cursor-not-allowed`}
      >
        {active && <Lock size={12} aria-hidden="true" />}
        {label}
      </button>
    );
  }
  if (active) return <button type="button" disabled={disabled} title={title} onClick={onClick} className={`${base} ${color} text-white border-transparent shadow-lg scale-105 z-10 active:scale-95 disabled:opacity-40 disabled:pointer-events-none`}>{label}</button>;
  return <button type="button" disabled={disabled} title={title} onClick={onClick} className={`${base} bg-white ${isCutType ? 'text-red-500 border-red-50 hover:bg-red-50' : 'text-slate-300 border-slate-100 hover:bg-slate-50'} active:scale-95 disabled:opacity-40 disabled:pointer-events-none`}>{label}</button>;
}
