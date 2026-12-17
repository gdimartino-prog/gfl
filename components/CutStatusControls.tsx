'use client';

import React from 'react';
import Link from 'next/link';
import { Check, Loader2, Lock, Scissors, RotateCw, UserCheck } from 'lucide-react';
import { CutStatus, CutStatusFilter, CutsConfig } from '@/lib/cutSelections';

export type CutsSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

const STATUS_BADGE_MAP: Record<CutStatus, { label: string; short: string; cls: string }> = {
  protected: {
    label: 'Protected',
    short: 'PROT',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  pullback: {
    label: 'Pullback',
    short: 'PB',
    cls: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  cut: {
    label: 'Cut',
    short: 'CUT',
    cls: 'bg-red-50 text-red-700 border-red-200',
  },
};

const TOGGLE_OPTIONS: Array<{
  value: CutStatus;
  fullLabel: string;
  compactLabel: string;
  activeCls: string;
}> = [
  {
    value: 'protected',
    fullLabel: 'Protect',
    compactLabel: 'Prot',
    activeCls: 'bg-emerald-600 text-white border-emerald-600 shadow-sm',
  },
  {
    value: 'pullback',
    fullLabel: 'Pullback',
    compactLabel: 'PB',
    activeCls: 'bg-blue-600 text-white border-blue-600 shadow-sm',
  },
  {
    value: 'cut',
    fullLabel: 'Cut',
    compactLabel: 'Cut',
    activeCls: 'bg-red-600 text-white border-red-600 shadow-sm',
  },
];

export function CutStatusToggle({
  status,
  canEdit,
  playerName,
  compact = false,
  isInjuryLocked = false,
  allowOverride = false,
  onSelect,
}: {
  status: CutStatus | null;
  canEdit: boolean;
  playerName: string;
  compact?: boolean;
  isInjuryLocked?: boolean;
  allowOverride?: boolean;
  onSelect: (next: CutStatus) => void;
}) {
  if (isInjuryLocked && (!canEdit || !allowOverride)) {
    if (status === 'protected' || status === 'pullback') {
      const meta = STATUS_BADGE_MAP[status];
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-lg border font-black uppercase tracking-wider whitespace-nowrap ${meta.cls} ${
            compact ? 'px-2.5 py-1 text-[10px]' : 'px-3 py-2 text-[10px] w-full justify-center'
          }`}
          title={`Commissioner override: ${meta.label} (post-deadline injury pickup)`}
        >
          <Lock size={compact ? 11 : 12} aria-hidden="true" />
          {compact ? `${meta.short} · OVR` : `${meta.label} · Override`}
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 text-teal-800 font-black uppercase tracking-wider whitespace-nowrap ${
          compact ? 'px-2.5 py-1 text-[10px]' : 'px-3 py-2 text-[10px] w-full justify-center'
        }`}
        title="Picked up for injury after the FA deadline — returns to Free Agency when healed and cannot be marked"
      >
        <Lock size={compact ? 11 : 12} aria-hidden="true" />
        {compact ? 'Injury · FA' : 'Injury Pickup — Returns to FA'}
      </span>
    );
  }

  if (!canEdit) {
    const meta = STATUS_BADGE_MAP[status ?? 'cut'];
    return (
      <span
        className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-[10px] font-black uppercase tracking-wider whitespace-nowrap ${meta.cls}`}
        title={`Status: ${meta.label}`}
      >
        {meta.label}
      </span>
    );
  }

  const effectiveStatus = isInjuryLocked ? status : (status ?? 'cut');

  return (
    <div className={compact ? 'inline-flex items-center gap-1.5' : 'flex flex-col gap-1.5 w-full'}>
      {isInjuryLocked && (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-teal-200 bg-teal-50 text-teal-800 text-[9px] font-black uppercase tracking-wider whitespace-nowrap self-start"
          title="Post-deadline injury pickup — locked for coaches; Commissioner override enabled"
        >
          <Lock size={10} aria-hidden="true" />
          {compact ? 'Inj Override' : 'Injury Pickup (Override)'}
        </span>
      )}
      <div
        role="group"
        aria-label={`Cut status for ${playerName}`}
        className={compact ? 'inline-flex items-center gap-1' : 'flex items-center gap-1.5 w-full'}
      >
        {TOGGLE_OPTIONS.map((opt) => {
          const active = effectiveStatus === opt.value;
          const isClearNoOp = opt.value === 'cut' && isInjuryLocked && effectiveStatus === null;
          const sizeCls = compact
            ? 'px-2.5 py-1.5 min-h-11 md:min-h-8 rounded-lg text-[10px]'
            : 'flex-1 py-2 px-3 min-h-11 sm:min-h-9 rounded-xl text-[10px]';
          const stateCls = active
            ? opt.activeCls
            : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200 hover:text-slate-900';
          const label =
            opt.value === 'cut' && isInjuryLocked
              ? 'Clear'
              : compact
                ? opt.compactLabel
                : opt.fullLabel;
          const ariaLabel =
            opt.value === 'cut' && isInjuryLocked
              ? `Clear override for ${playerName}`
              : `${label} ${playerName}`;

          return (
            <button
              key={opt.value}
              type="button"
              disabled={isClearNoOp}
              aria-pressed={active}
              aria-label={ariaLabel}
              title={opt.value === 'cut' && isInjuryLocked ? 'Clear override (returns to FA)' : opt.fullLabel}
              onClick={() => onSelect(opt.value)}
              className={`${sizeCls} ${stateCls} border font-black uppercase tracking-wider whitespace-nowrap transition-all active:scale-95 disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CutStatusMiniBadge({
  status,
  isInjuryLocked = false,
}: {
  status: CutStatus | null;
  isInjuryLocked?: boolean;
}) {
  if (isInjuryLocked && !status) {
    return (
      <span
        title="Injury Pickup — Returns to FA"
        className="shrink-0 inline-block px-1.5 py-0.5 rounded border text-[8px] font-black uppercase tracking-wider leading-none bg-teal-50 text-teal-800 border-teal-200"
      >
        INJ
      </span>
    );
  }
  const meta = STATUS_BADGE_MAP[status ?? 'cut'];
  return (
    <span
      title={meta.label}
      className={`shrink-0 inline-block px-1.5 py-0.5 rounded border text-[8px] font-black uppercase tracking-wider leading-none ${meta.cls}`}
    >
      {meta.short}
    </span>
  );
}

export function CutsSummaryBar({
  cutsYear,
  counts,
  config,
  statusFilter,
  onStatusFilterChange,
  canEdit,
  isExpired,
  saveState,
  lockedCount = 0,
  compact = false,
}: {
  cutsYear: string;
  counts: { protected: number; pullback: number; cut: number };
  config: CutsConfig;
  statusFilter: CutStatusFilter;
  onStatusFilterChange: (f: CutStatusFilter) => void;
  canEdit: boolean;
  isExpired: boolean;
  saveState: CutsSaveState;
  lockedCount?: number;
  compact?: boolean;
}) {
  const filterOptions: Array<{ key: CutStatusFilter; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'protected', label: 'Protected' },
    { key: 'pullback', label: 'Pullback' },
    { key: 'cut', label: 'Cut' },
  ];

  const isDark = !compact;
  const containerCls = isDark
    ? 'bg-slate-900 text-white rounded-[2rem] p-6 shadow-xl border border-slate-800 flex flex-col xl:flex-row xl:items-center justify-between gap-5'
    : 'bg-slate-50 text-slate-900 rounded-2xl p-4 mb-6 border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4';

  const protAtLimit = counts.protected === config.protectedLimit;
  const pullAtLimit = counts.pullback === config.pullbackLimit;

  return (
    <div className={containerCls}>
      {/* Left: Season label + Counts */}
      <div className="flex flex-wrap items-center gap-4 md:gap-6">
        <div className="flex items-center gap-2">
          <Scissors size={14} className={isDark ? 'text-blue-400' : 'text-blue-600'} />
          <span className={`text-[10px] font-black uppercase tracking-widest ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
            {cutsYear ? `Season ${cutsYear} Cuts` : 'Roster Cuts'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 md:gap-5">
          <div className="flex items-center gap-1.5">
            <UserCheck size={14} className="text-emerald-500" />
            <span className={`text-xs font-black uppercase tracking-wider ${protAtLimit ? (isDark ? 'text-emerald-400' : 'text-emerald-700') : isDark ? 'text-white' : 'text-slate-900'}`}>
              Protected {counts.protected}
              <span className={isDark ? 'text-slate-300 ml-0.5' : 'text-slate-600 ml-0.5'}>/{config.protectedLimit}</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <RotateCw size={14} className="text-blue-500" />
            <span className={`text-xs font-black uppercase tracking-wider ${pullAtLimit ? (isDark ? 'text-blue-400' : 'text-blue-700') : isDark ? 'text-white' : 'text-slate-900'}`}>
              Pullback {counts.pullback}
              <span className={isDark ? 'text-slate-300 ml-0.5' : 'text-slate-600 ml-0.5'}>/{config.pullbackLimit}</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Scissors size={13} className="text-red-500" />
            <span className={`text-xs font-black uppercase tracking-wider ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>
              Cut {counts.cut}
            </span>
          </div>
          {lockedCount > 0 && (
            <span
              title="Players picked up for injury after the FA deadline return to Free Agency when healed and cannot be marked"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-black uppercase tracking-wider ${
                isDark
                  ? 'bg-teal-500/15 text-teal-300 border-teal-500/30'
                  : 'bg-teal-50 text-teal-800 border-teal-200'
              }`}
            >
              <Lock size={11} aria-hidden="true" />
              {lockedCount} Locked (Injury)
            </span>
          )}
        </div>
      </div>

      {/* Middle: Filter pills */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by cut status">
        {filterOptions.map(({ key, label }) => {
          const active = statusFilter === key;
          const activeCls =
            key === 'protected'
              ? 'bg-emerald-600 text-white border-emerald-600'
              : key === 'pullback'
                ? 'bg-blue-600 text-white border-blue-600'
                : key === 'cut'
                  ? 'bg-red-600 text-white border-red-600'
                  : isDark
                    ? 'bg-white text-slate-900 border-white'
                    : 'bg-slate-900 text-white border-slate-900';
          const inactiveCls = isDark
            ? 'bg-slate-800 text-slate-300 border-slate-700 hover:text-white'
            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100';

          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => onStatusFilterChange(key)}
              className={`px-3.5 py-1.5 min-h-11 sm:min-h-9 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${active ? activeCls : inactiveCls}`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Right: Save indicator, access badge, Cuts Portal link */}
      <div className="flex flex-wrap items-center gap-3">
        <span aria-live="polite" className="text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1.5 min-w-[72px]">
          {saveState === 'pending' && (
            <span className={isDark ? 'text-amber-400' : 'text-amber-700'}>Unsaved...</span>
          )}
          {saveState === 'saving' && (
            <span className={`inline-flex items-center gap-1 ${isDark ? 'text-blue-400' : 'text-blue-700'}`}>
              <Loader2 size={12} className="animate-spin" /> Saving...
            </span>
          )}
          {saveState === 'saved' && (
            <span className={`inline-flex items-center gap-1 ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
              <Check size={12} /> Saved
            </span>
          )}
          {saveState === 'error' && (
            <span className={isDark ? 'text-red-400' : 'text-red-700'}>Save failed</span>
          )}
        </span>

        {isExpired ? (
          <span className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider border ${isDark ? 'bg-red-500/15 text-red-300 border-red-500/30' : 'bg-red-50 text-red-700 border-red-200'}`}>
            Deadline Passed · Read Only
          </span>
        ) : !canEdit ? (
          <span className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider border ${isDark ? 'bg-slate-800 text-slate-300 border-slate-700' : 'bg-slate-200/70 text-slate-700 border-slate-300'}`}>
            Read Only
          </span>
        ) : null}

        <Link
          href="/cuts"
          className={`text-[10px] font-black uppercase tracking-wider whitespace-nowrap transition-colors rounded-lg px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${isDark ? 'text-blue-400 hover:text-blue-300' : 'text-blue-700 hover:text-blue-900'}`}
        >
          Cuts Portal →
        </Link>
      </div>
    </div>
  );
}
