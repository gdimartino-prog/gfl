import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseDivisions,
  parseTeams,
  parseSked,
  pickLatestSeasonDir,
  parseTeamShortcodes,
  parseTeamRosterFile,
  parseFreeAgentsFile,
  buildApcfPlayersCsv,
  type ApcfPlayerRow,
} from '../lib/apcfParser';

interface SyncStateEntry {
  playersCsvSha256?: string;
  updatedAt?: string;
}

type SyncStateMap = Record<string, SyncStateEntry>;

const STATE_FILE = path.join(os.tmpdir(), 'gfl-apcf-sync-state.json');

function readSyncState(): SyncStateMap {
  try {
    if (!fs.existsSync(STATE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SyncStateMap)
      : {};
  } catch {
    return {};
  }
}

function writeSyncState(state: SyncStateMap) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // Non-fatal: cache write failure only causes Complete League.csv to be sent next time.
  }
}

function getArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.slice(2).find(a => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

async function main() {
  const baseDir = getArg('base') || process.env.APCF_SEASONS_DIR || 'C:\\dksports-data\\football\\Seasons';
  const explicitDir = getArg('dir');
  const explicitYear = getArg('year');
  const dryRun = hasFlag('dry-run');
  const forcePlayers = hasFlag('players');
  const skipPlayers = hasFlag('skip-players');
  const useCsv = hasFlag('use-csv');
  const baseUrl = (getArg('url') || process.env.NEXT_PUBLIC_APP_URL || 'https://afl.gddevco.com').replace(/\/+$/, '');

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    console.error(`Invalid --url value: ${baseUrl}`);
    process.exit(1);
  }
  const isLoopback = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
  if (parsedUrl.protocol !== 'https:' && !isLoopback) {
    console.error(`Refusing to send CRON_SECRET over non-HTTPS URL: ${baseUrl}`);
    process.exit(1);
  }

  let seasonDir: string;
  let year: number;

  if (explicitDir) {
    seasonDir = path.resolve(explicitDir);
    if (explicitYear) {
      year = parseInt(explicitYear, 10);
    } else {
      const m = path.basename(seasonDir).match(/(\d{4})/);
      if (!m) {
        console.error(`Could not infer year from directory "${seasonDir}". Pass --year=YYYY.`);
        process.exit(1);
      }
      year = parseInt(m[1], 10);
    }
  } else {
    if (!fs.existsSync(baseDir)) {
      console.error(`Seasons base directory not found: ${baseDir}`);
      process.exit(1);
    }
    const entries = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
    const latest = pickLatestSeasonDir(entries);
    if (!latest) {
      console.error(`No GFL<YEAR> folder found under: ${baseDir}`);
      process.exit(1);
    }
    seasonDir = path.join(baseDir, latest.folder);
    year = explicitYear ? parseInt(explicitYear, 10) : latest.year;
  }

  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    console.error(`Invalid season year: ${year}`);
    process.exit(1);
  }

  const divPath = path.join(seasonDir, 'DIVISION');
  const cityPath = path.join(seasonDir, 'CITY');
  const skedPath = path.join(seasonDir, 'SKED');

  for (const required of [divPath, cityPath, skedPath]) {
    if (!fs.existsSync(required)) {
      console.error(`Missing required APCF file: ${required}`);
      process.exit(1);
    }
  }

  const divisions = parseDivisions(fs.readFileSync(divPath, 'latin1'));
  const teamMap = parseTeams(fs.readFileSync(cityPath), divisions);
  const parsed = parseSked(fs.readFileSync(skedPath), teamMap);

  // Build or read player payload (binary TEAMS + FB3.* + AGENTS by default, or --use-csv)
  const state = readSyncState();
  const stateKey = `${baseUrl}|${seasonDir}`;
  let playersCsv: string | undefined;
  let playersCsvHash: string | undefined;
  let playersStatus = 'skipped';

  if (skipPlayers) {
    playersStatus = 'skipped (--skip-players)';
  } else if (useCsv) {
    const playersCsvPath = path.join(seasonDir, 'Complete League.csv');
    if (!fs.existsSync(playersCsvPath)) {
      console.error(`Missing Complete League.csv for --use-csv: ${playersCsvPath}`);
      process.exit(1);
    }
    const rawCsv = fs.readFileSync(playersCsvPath, 'utf8');
    const rowCount = Math.max(0, rawCsv.split(/\r?\n/).filter(Boolean).length - 1);
    playersCsvHash = crypto.createHash('sha256').update(rawCsv, 'utf8').digest('hex');
    const prevHash = state[stateKey]?.playersCsvSha256;
    if (forcePlayers || prevHash !== playersCsvHash) {
      playersCsv = rawCsv;
      playersStatus = `Complete League.csv: will sync (${rowCount} rows, ${forcePlayers ? 'forced' : 'changed'})`;
    } else {
      playersStatus = `Complete League.csv: unchanged since last sync (${rowCount} rows — skipped)`;
    }
  } else {
    const teamsPath = path.join(seasonDir, 'TEAMS');
    const agentsPath = path.join(seasonDir, 'AGENTS');
    for (const required of [teamsPath, agentsPath]) {
      if (!fs.existsSync(required)) {
        console.error(`Missing required APCF player file: ${required}`);
        process.exit(1);
      }
    }

    const shortMap = parseTeamShortcodes(fs.readFileSync(teamsPath), teamMap);
    const allPlayers: ApcfPlayerRow[] = [];
    let rosteredCount = 0;

    for (const [id, info] of teamMap) {
      const fbPath = path.join(seasonDir, `FB3.${id}`);
      if (!fs.existsSync(fbPath)) {
        console.error(`Missing required team roster file for ${info.name}: ${fbPath}`);
        process.exit(1);
      }
      const short = shortMap.get(id) || info.name;
      const teamPlayers = parseTeamRosterFile(fs.readFileSync(fbPath), short);
      rosteredCount += teamPlayers.length;
      allPlayers.push(...teamPlayers);
    }

    const faPlayers = parseFreeAgentsFile(fs.readFileSync(agentsPath));
    allPlayers.push(...faPlayers);

    const generatedCsv = buildApcfPlayersCsv(allPlayers);
    playersCsvHash = crypto.createHash('sha256').update(generatedCsv, 'utf8').digest('hex');
    const prevHash = state[stateKey]?.playersCsvSha256;

    if (forcePlayers || prevHash !== playersCsvHash) {
      playersCsv = generatedCsv;
      playersStatus = `binary FB3.* + AGENTS: will sync (${rosteredCount} rostered + ${faPlayers.length} FA = ${allPlayers.length} total, ${forcePlayers ? 'forced' : 'changed'})`;
    } else {
      playersStatus = `binary FB3.* + AGENTS: unchanged since last sync (${rosteredCount} rostered + ${faPlayers.length} FA = ${allPlayers.length} total — skipped)`;
    }
  }

  console.log(`Season folder: ${seasonDir} (Year ${year})`);
  console.log(
    `Parsed ${parsed.games.length} games (${parsed.playedCount} played, ${parsed.unplayedCount} unplayed) across ${parsed.teams.length} teams.`,
  );
  console.log(`Players (${playersStatus})`);

  if (dryRun) {
    const byDiv = new Map<string, typeof parsed.standings>();
    for (const s of parsed.standings) {
      const list = byDiv.get(s.division) ?? [];
      list.push(s);
      byDiv.set(s.division, list);
    }
    for (const [div, rows] of byDiv) {
      console.log(`\n-- ${div} --`);
      rows
        .sort((a, b) => (b.wins - a.wins) || (a.losses - b.losses) || ((b.offPts - b.defPts) - (a.offPts - a.defPts)))
        .forEach(r =>
          console.log(
            `  ${r.team.padEnd(14)} ${r.wins}-${r.losses}-${r.ties}  Pts:${String(r.offPts).padStart(3)}  Opp:${String(r.defPts).padStart(3)}`,
          ),
        );
    }
    console.log('\n[dry-run] No changes pushed.');
    return;
  }

  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    console.error('CRON_SECRET is not set in .env.local or environment.');
    process.exit(1);
  }

  const res = await fetch(`${baseUrl}/api/sync/apcf`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({
      year,
      games: parsed.games,
      standings: parsed.standings,
      ...(playersCsv ? { playersCsv } : {}),
    }),
    signal: AbortSignal.timeout(playersCsv ? 75_000 : 30_000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Sync failed (${res.status}):`, data.error || JSON.stringify(data));
    process.exit(1);
  }

  if (playersCsv && playersCsvHash && data.players?.synced) {
    state[stateKey] = {
      playersCsvSha256: playersCsvHash,
      updatedAt: new Date().toISOString(),
    };
    writeSyncState(state);
  }

  const playersMsg = data.players?.synced
    ? `Players (${data.players.message}; IR restored: ${data.players.irRestored})`
    : 'Players (skipped — unchanged)';

  console.log(
    `Sync complete for ${data.year}: Schedule (${data.schedule.updated} updated, ${data.schedule.inserted} inserted, ${data.schedule.unchanged} unchanged) | Standings (${data.standings.synced} updated, ${data.standings.unchanged} unchanged) | ${playersMsg}`,
  );
}

main().catch((err) => {
  console.error('Sync failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
