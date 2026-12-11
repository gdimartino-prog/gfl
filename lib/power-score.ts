function mapPositionToken(token: string): string | null {
  if (token === 'QB') return 'QB';
  if (token === 'RB' || token === 'HB' || token === 'FB') return 'RB';
  if (token === 'WR') return 'WR';
  if (token === 'TE') return 'TE';
  if (['OL', 'OT', 'OG', 'C', 'G', 'T'].includes(token)) return 'OL';
  if (['DL', 'DE', 'DT', 'NT'].includes(token)) return 'DL';
  if (['LB', 'ILB', 'OLB', 'MLB'].includes(token)) return 'LB';
  if (['DB', 'CB', 'S', 'SS', 'FS'].includes(token)) return 'DB';
  if (token === 'K') return 'K';
  if (token === 'P') return 'P';
  return null;
}

export function posGroup(
  offense: string | null,
  defense: string | null,
  special: string | null,
  position: string | null,
): string {
  for (const field of [offense, defense, special, position]) {
    if (!field) continue;
    for (const part of field.toUpperCase().split(/[-/]/)) {
      const mapped = mapPositionToken(part.trim());
      if (mapped) return mapped;
    }
  }
  return 'OTHER';
}

export function powerScore(
  offense: string | null,
  defense: string | null,
  special: string | null,
  position: string | null,
  stats: Record<string, number> | null,
): number {
  if (!stats) return 0;
  const group = posGroup(offense, defense, special, position);
  const g = (k: string) => stats[k] ?? 0;
  let raw = 0;
  switch (group) {
    case 'QB':
      raw = g('passingYards') * 0.04 + g('passingTouchdowns') * 4 - g('interceptions') * 2 + g('rushingYards') * 0.1 + g('rushingTouchdowns') * 6;
      break;
    case 'RB':
      raw = g('rushingYards') * 0.1 + g('rushingTouchdowns') * 6 + g('receivingYards') * 0.1 + g('receivingTouchdowns') * 6;
      break;
    case 'WR':
    case 'TE':
      raw = g('receivingYards') * 0.1 + g('receivingTouchdowns') * 6;
      break;
    case 'K':
      raw = g('fieldGoalsMade') * 3 + g('extraPointsMade') * 1;
      break;
    case 'DL':
    case 'LB':
    case 'DB':
      raw = g('totalTackles') * 0.5 + g('sacks') * 3 + g('interceptions') * 3 + g('passesDefended') * 1 + g('tacklesForLoss') * 1 + g('forcedFumbles') * 2 + g('fumbleRecoveries') * 2;
      break;
    case 'OL':
      raw = g('gamesPlayed') * 1;
      break;
    default:
      raw = 0;
  }
  return Math.round(raw * 10) / 10;
}
