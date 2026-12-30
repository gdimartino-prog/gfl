import type { GflRating, GflStats } from '../lib/gflRosterStats';

export type { GflRating, GflStats };

export interface AutoPickQueueItem {
  id: number;
  playerId: number;
  playerName: string;
  position: string | null;
  sortOrder: number;
}

export interface ScheduleGame {
  id?: number;
  year?: string | number | null;
  status?: string;
  home?: string | null;
  visitor?: string | null;
  hScore?: string | number | null;
  vScore?: string | number | null;
  week?: string | number;
  isBye?: boolean | null;
}

export interface Team {
  name: string;
  short: string;
  team: string;
  teamshort: string;
  coach?: string;
  email?: string;
  mobile?: string;
  commissioner?: boolean;
  nickname?: string;
  status?: string;
  lastSync?: string;
}

export interface PlayerStats {
  games?: string | number;
  passing?: {
    att?: string | number;
    attempts?: string | number;
    comp?: string | number;
    completions?: string | number;
    yds?: string | number;
    yards?: string | number;
    int?: string | number;
    interceptions?: string | number;
    td?: string | number;
    tds?: string | number;
  };
  rushing?: {
    att?: string | number;
    attempts?: string | number;
    yds?: string | number;
    yards?: string | number;
    long?: string | number;
    td?: string | number;
    tds?: string | number;
  };
  receiving?: {
    receptions?: string | number;
    rec?: string | number;
    yds?: string | number;
    yards?: string | number;
    long?: string | number;
    td?: string | number;
    tds?: string | number;
  };
  defense?: {
    int?: string | number;
    interceptions?: string | number;
    tackles?: string | number;
    sacks?: string | number;
    stuffs?: string | number;
  };
}

export interface Player {
  identity: string;
  name?: string;
  first?: string;
  last?: string;
  pos?: string;
  position?: string;
  offense?: string;
  defense?: string;
  special?: string;
  age?: number;
  espnId?: string | null;
  salary?: string | number;
  isIR?: boolean;
  team?: string;
  group?: string;
  core?: {
    first?: string;
    last?: string;
    age?: number;
    team?: string;
    pos?: {
      off?: string;
      def?: string;
      spec?: string;
    };
  };
  contract?: {
    salary?: string | number;
  };
  ratings?: {
    [key: string]: string | number | undefined;
  };
  dur?: string;
  run?: string;
  pass?: string;
  overall?: string | number;
  receiving?: string | number | null;
  stats?: PlayerStats;
  allStats?: Record<string, string>;
  nflTeam?: string | null;
  gflStats?: GflStats;
}

export interface DraftPick {
  id: number;
  year: number;
  round: number;
  overall: number;
  originalTeam: string;
  currentOwner: string;
  currentOwnerCode?: string;
  status: string;
  draftedPlayer: string;
  draftedPlayerPosition?: string;
  timestamp: string;
  scheduledAt?: string | null;
  effectiveClockStart?: string | null;
  wasLate?: boolean;
  currentOwnerStrikes?: number;
  currentOwnerAvgPickMs?: number | null;
  via: string | null;
  history?: string;
  draftType?: string;
}

export interface StandingRow {
  year: string | number;
  team: string;
  teamshort?: string;
  short?: string;
  nickname?: string;
  coach?: string;
  gm?: string;
  won: number;
  lost: number;
  tie: number;
  pct: number;
  offPts: number;
  defPts: number;
  diff: number;
  division?: string;
  isDivWinner?: boolean;
  isPlayoff?: boolean;
  isSuperBowl?: boolean;
  isChampion?: boolean;
  oldTeamName?: string | null;
}

export type PollType = 'rule_change' | 'general';

export type PollStatus = 'open' | 'closed' | 'runoff_needed' | 'null_quorum' | 'tied';

export interface PollVoterSummary {
  teamId: number;
  teamName: string;
  teamshort: string;
  coach: string;
  isProxy: boolean;
  votedAt: string;
}

export interface PollOptionView {
  id: number;
  label: string;
  sortOrder: number;
  voteCount: number | null;
  percentage: number | null;
  voters: PollVoterSummary[];
}

export interface PollActiveTeam {
  id: number;
  name: string;
  teamshort: string;
  coach: string;
}

export interface PollOutcome {
  status: Exclude<PollStatus, 'open'>;
  winnerOptionId: number | null;
  totalVotes: number;
  quorumRequired: number;
  quorumMet: boolean;
  majorityRequired: number | null;
  suggestedRunoffOptionIds: number[];
  hasRunoffTie: boolean;
  tiedAtCutoffOptionIds: number[];
}

export interface PollItem {
  id: number;
  leagueId: number;
  title: string;
  description: string | null;
  pollType: PollType;
  status: PollStatus;
  effectiveSeason: number | null;
  constitutionRef: string | null;
  parentPollId: number | null;
  childRunoffPollId: number | null;
  winnerOptionId: number | null;
  eligibleTeamCount: number;
  quorumRequired: number;
  majorityRequired: number | null;
  votesCast: number;
  quorumMet: boolean;
  isVotingOpen: boolean;
  isExpiredPendingFinalization: boolean;
  choicesHidden: boolean;
  computedOutcome: PollOutcome | null;
  e10Locked: boolean;
  closesAt: string;
  closedAt: string | null;
  lastReminderAt: string | null;
  createdAt: string;
  createdBy: string;
  myVoteOptionId: number | null;
  options: PollOptionView[];
  votedTeams: PollVoterSummary[];
  nonVotedTeams: PollActiveTeam[];
}

export interface PollsViewer {
  teamId: number | null;
  teamshort: string | null;
  teamName: string | null;
  isPrivileged: boolean;
  isDemo: boolean;
  canVote: boolean;
  canManage: boolean;
}

export interface PollsPayload {
  polls: PollItem[];
  activeTeams: PollActiveTeam[];
  currentSeason: number | null;
  viewer: PollsViewer;
}

export type ChangelogCategory =
  | 'Transactions'
  | 'Rosters'
  | 'Polls'
  | 'Schedule & Stats'
  | 'Draft'
  | 'Account & Settings'
  | 'Commissioner'
  | 'General';

export type ChangelogAudience = 'coaches' | 'commissioners';

export interface ChangelogEntry {
  id: string;
  date: string; // YYYY-MM-DD
  category: ChangelogCategory;
  title: string;
  summary: string;
  audience?: ChangelogAudience;
}
