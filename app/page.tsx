import Link from 'next/link';
import Image from 'next/image';
import { Suspense } from 'react';
import WeeklyScheduleWidget from '@/components/WeeklyScheduleWidget';
import { auth } from "@/auth";
import LogoutButton from '@/components/LogoutButton';
import { getLeagueId } from '@/lib/getLeagueId';
import { getLeagueRow } from '@/lib/getLeagueInfo';
import DemoLoginButton from '@/components/DemoLoginButton';
import { getResources } from '@/lib/getResources';
import { getLatestChangelogId } from '@/lib/changelog';
import ChangelogNewBadge from '@/components/ChangelogNewBadge';

export default async function HomePage() {
  const session = await auth();
  const latestChangelogId = getLatestChangelogId();

  let leagueName = 'Football League';
  let leagueSlug = '';
  let legacyUrl: string | null = null;
  let leagueId = 1;
  let photosResource: { url: string | null } | null = null;
  if (session) {
    try {
      leagueId = await getLeagueId();
      const row = await getLeagueRow(leagueId);
      if (row?.name) leagueName = row.name;
      if (row?.slug) leagueSlug = row.slug.toUpperCase();
      legacyUrl = row?.legacyUrl ?? null;
    } catch {}
  }
  try {
    // Reuse the cached resources map instead of a per-render DB query
    const grouped = await getResources(leagueId);
    for (const group of Object.values(grouped)) {
      const hit = group.find(r => r.title === 'Player Photos');
      if (hit?.url) { photosResource = { url: hit.url }; break; }
    }
  } catch {}

  const cards = [
    {
      title: 'Team Rosters',
      desc: 'View depth charts, roster sizes, and draft picks.',
      href: '/rosters',
      icon: '📋',
      color: 'border-blue-500',
      protected: false
    },
    {
      title: 'League Resources',
      desc: 'Download season files, player photos, and the Encyclopedia.',
      href: '/resources',
      icon: '📂',
      color: 'border-indigo-500',
      protected: false
    },
    {
      title: 'Coach (COA) Hub', // NEW CARD
      desc: 'Upload and Download team .COA files.' ,
      href: '/coaching',
      icon: '📡',
      color: 'border-blue-600',
      protected: true 
    },
    {
      title: 'Transactions',
      desc: 'Execute player adds, drops, and team trades.',
      href: '/transactions',
      icon: '🤝',
      color: 'border-green-500',
      protected: true 
    },
    {
      title: 'Roster Cuts',
      desc: 'Select protected and pullback players for the new season.',
      href: '/cuts',
      icon: '✂️',
      color: 'border-amber-500',
      protected: true
    },
    {
      title: 'Draft Board',
      desc: 'Track live selections, available players, and draft order.',
      href: '/draft',
      icon: '🏈',
      color: 'border-purple-500',
      protected: true
    },
    {
      title: 'Standings',
      desc: 'View Current Season standings and all-time league history.',
      href: '/standings',
      icon: '🏆',
      color: 'border-blue-600',
      protected: false
    },
    {
      title: 'League Polls',
      desc: 'Vote on rule proposals, track quorum, and review enacted decisions.',
      href: '/polls',
      icon: '🗳️',
      color: 'border-indigo-500',
      protected: true
    },
    ...(leagueId === 1 ? [{
      title: 'Training',
      desc: 'Find nearby recovery facilities for player "rehabilitation".',
      href: 'https://www.google.com/search?q=asian+massage+spa+near+me',
      icon: '💆‍♂️',
      color: 'border-emerald-500',
      isExternal: true,
      protected: false
    }] : []),
    ...(session ? [{
      title: `Classic ${leagueSlug ? leagueSlug + ' ' : ''}Site`,
      desc: legacyUrl ? 'Access legacy records, old standings, and historical data.' : 'Classic site not configured — set the URL in Commissioner settings.',
      href: legacyUrl ?? '#',
      icon: '🏛️',
      color: legacyUrl ? 'border-slate-500' : 'border-slate-300',
      isExternal: !!legacyUrl,
      protected: false,
      disabled: !legacyUrl,
    }] : []),
    {
      title: 'Franchise Settings',
      desc: 'Update your coach profile and perform security password resets.',
      href: '/settings',
      icon: '⚙️',
      color: 'border-slate-600',
      protected: true
    },
    {
      title: 'Commissioner',
      desc: 'Approve coaches, manage league settings, and import data files.',
      href: '/maintenance',
      icon: '🛠️',
      color: 'border-red-500',
      protected: true
    },
    {
      title: 'User Manual',
      desc: 'Step-by-step guide covering every feature of the Front Office.',
      href: '/manual',
      icon: '📖',
      color: 'border-sky-500',
      protected: false
    },
    {
      title: "What's New",
      desc: 'Plain-English log of recent features, fixes, and improvements.',
      href: '/changelog',
      icon: '✨',
      color: 'border-cyan-500',
      protected: false,
      showChangelogBadge: true,
    },
    ...(photosResource?.url ? [{
      title: 'Player Photos',
      desc: 'Download Action PC Football player headshots for league rosters (106×116 px).',
      href: photosResource.url,
      icon: '📸',
      color: 'border-violet-500',
      isExternal: true,
      protected: false,
    }] : []),
  ];

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-8">
      <header className="mb-12 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="flex items-center gap-6">
          <div className="bg-white p-2 rounded-xl shadow-sm border border-slate-100">
              <Image
              src="/icon.png"
              alt={`${leagueName} Logo`}
              className="h-20 w-auto object-contain"
              width={80}
              height={80}
              style={{ width: 'auto' }}
            />
          </div>

          <div className="text-left">
            <h1 className="text-5xl font-black text-gray-900 tracking-tighter uppercase italic leading-none">
              Front <span className="text-blue-600">Office</span>
            </h1>
            <p className="text-gray-500 font-bold uppercase text-[10px] tracking-[0.3em] mt-3">
                {leagueName} Manager Dashboard
            </p>
          </div>
        </div>

        {session && (
          <div className="bg-blue-50 px-4 py-2 rounded-full border border-blue-100 flex items-center gap-3">
             <span className="w-2 h-2 bg-blue-500 rounded-full animate-pulse"></span>
             <span className="text-[10px] font-black text-blue-700 uppercase tracking-widest">
               Authenticated: {session.user?.name}
             </span>
          </div>
        )}
      </header>

      {/* DEMO BANNER — shown to unauthenticated visitors */}
      {!session && (
        <div className="mb-8">
          <div className="flex items-center justify-between bg-slate-900 text-white rounded-2xl px-6 py-5 shadow-lg">
            <div>
              <p className="text-[9px] font-black uppercase tracking-[0.25em] text-slate-400 mb-1">Free to explore</p>
              <p className="text-base font-black uppercase italic tracking-tight leading-tight">Try the Demo League</p>
              <p className="text-[11px] text-slate-400 mt-1 font-medium">Full read-only access — no account needed</p>
            </div>
            <DemoLoginButton />
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">

        {/* LEFT COLUMN: Tool Cards */}
        <div className="lg:col-span-8">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {cards.map((card) => {
              const isLocked = card.protected && !session;
              const isDisabled = (card as { disabled?: boolean }).disabled;
              const cardClasses = `block p-6 bg-white border-t-4 ${card.color} rounded-2xl shadow-sm transition-all text-left h-full ${isDisabled ? 'opacity-50 cursor-not-allowed' : 'hover:shadow-xl hover:-translate-y-1 group'} ${isLocked ? 'opacity-75 grayscale-[0.5]' : ''}`;

              const innerContent = (
                <>
                  <div className="flex justify-between items-start">
                    <div className="text-4xl mb-4 group-hover:rotate-12 transition-transform inline-block">
                      {isLocked ? '🔒' : card.icon}
                    </div>
                    {isLocked && (
                      <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest bg-slate-100 px-2 py-1 rounded">
                        Login Required
                      </span>
                    )}
                    {isDisabled && (
                      <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest bg-slate-100 px-2 py-1 rounded">
                        Not Configured
                      </span>
                    )}
                    {(card as { showChangelogBadge?: boolean }).showChangelogBadge && !isLocked && !isDisabled && (
                      <ChangelogNewBadge latestId={latestChangelogId} variant="pill" />
                    )}
                  </div>
                  <h2 className="text-xl font-black text-gray-800 uppercase tracking-tight leading-tight">
                    {card.title}
                  </h2>
                  <p className="text-gray-500 mt-2 text-sm leading-relaxed font-medium">
                    {card.desc}
                  </p>
                  {!isDisabled && (
                    <div className={`mt-4 text-[10px] font-black opacity-0 group-hover:opacity-100 transition-opacity uppercase tracking-widest ${card.color.replace('border-', 'text-')}`}>
                      {isLocked ? 'Unlock via Login →' : ((card as { isDownload?: boolean }).isDownload ? 'Download ↓' : card.isExternal ? 'External Link ↗' : 'Launch Tool →')}
                    </div>
                  )}
                </>
              );

              if (isDisabled) {
                return <div key={card.title} className={cardClasses}>{innerContent}</div>;
              }

              return card.isExternal ? (
                <a
                  key={card.title}
                  href={card.href}
                  target={(card as { isDownload?: boolean }).isDownload ? '_self' : '_blank'}
                  rel="noopener noreferrer"
                  {...((card as { isDownload?: boolean }).isDownload ? { download: true } : {})}
                  className={cardClasses}
                >
                  {innerContent}
                </a>
              ) : (
                <Link key={card.title} href={isLocked ? '/login' : card.href} className={cardClasses}>
                  {innerContent}
                </Link>
              );
            })}
          </div>


          {/* AUTHORIZED FOOTER ACTIONS */}
          {session && (
            <div className="mt-8 pt-8 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-end gap-4">
               <div className="flex items-center gap-6">
                 <div className="h-4 w-[1px] bg-slate-200" />
                 <LogoutButton />
               </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: Live Sidebar */}
        <div className="lg:col-span-4">
          <Suspense fallback={<div className="bg-white rounded-[2rem] border border-slate-100 shadow-sm p-6 text-slate-400 text-sm">Loading schedule...</div>}>
            <WeeklyScheduleWidget leagueId={leagueId} />
          </Suspense>
        </div>

      </div>
    </div>
  );
}