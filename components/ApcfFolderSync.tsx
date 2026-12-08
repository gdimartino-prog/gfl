"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FolderSync, FolderOpen, RefreshCw, CheckCircle2, AlertCircle } from "lucide-react";
import {
  APCF_NEEDED_FILE_RE,
  inferSeasonYear,
  parseApcfBinaryBundle,
  type ApcfBinaryBundleResult,
} from "@/lib/apcfParser";
import {
  clearSavedApcfFolder,
  loadSavedApcfFolder,
  saveApcfFolder,
  type ApcfDirectoryHandle,
} from "@/lib/apcfFolderStore";

interface WindowWithDirPicker extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: "read" | "readwrite";
    startIn?: ApcfDirectoryHandle | "desktop" | "documents" | "downloads" | "music" | "pictures" | "videos";
  }) => Promise<ApcfDirectoryHandle>;
}

interface PreviewState {
  folderName: string;
  bundle: ApcfBinaryBundleResult;
  playersHash: string | null;
  playersUnchanged: boolean;
}

interface SyncResultSummary {
  year: number;
  schedule: { updated: number; inserted: number; unchanged: number; total: number };
  standings: { synced: number; unchanged: number; total: number };
  players:
    | { synced: true; message: string; irRestored: number }
    | { synced: false; skipped: true };
}

type SyncStatus = "idle" | "reading" | "preview" | "syncing" | "done" | "error";

async function sha256Hex(text: string): Promise<string | null> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

function getStorageItem(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function setStorageItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export default function ApcfFolderSync({
  leagueId = 1,
  defaultYear,
}: {
  leagueId?: number;
  defaultYear?: string;
}) {
  const dirInputRef = useRef<HTMLInputElement | null>(null);
  const defaultYearRef = useRef(defaultYear);

  useEffect(() => {
    defaultYearRef.current = defaultYear;
  }, [defaultYear]);

  const [status, setStatus] = useState<SyncStatus>("idle");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [savedHandle, setSavedHandle] = useState<ApcfDirectoryHandle | null>(null);
  const [seasonYear, setSeasonYear] = useState<string>(
    defaultYear || String(new Date().getFullYear()),
  );
  const [editingYear, setEditingYear] = useState<boolean>(false);
  const [includePlayers, setIncludePlayers] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [syncResult, setSyncResult] = useState<SyncResultSummary | null>(null);

  useEffect(() => {
    const input = dirInputRef.current;
    if (!input) return;
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("directory", "");
  }, []);

  const processParsedFolder = useCallback(
    async (fileMap: Map<string, Uint8Array>, folderName: string) => {
      const bundle = parseApcfBinaryBundle(fileMap);
      const detectedYear =
        inferSeasonYear(folderName) ??
        (parseInt(defaultYearRef.current || "", 10) || new Date().getFullYear());

      let playersHash: string | null = null;
      let playersUnchanged = false;

      if (bundle.players.available) {
        playersHash = await sha256Hex(bundle.players.playersCsv);
        if (playersHash) {
          const storedHash = getStorageItem(
            `apcf-players-hash:${leagueId}:${folderName}:${detectedYear}`,
          );
          playersUnchanged = storedHash === playersHash;
        }
        setIncludePlayers(!playersUnchanged);
      } else {
        setIncludePlayers(false);
      }

      setSeasonYear(String(detectedYear));
      setEditingYear(false);
      setPreview({
        folderName,
        bundle,
        playersHash,
        playersUnchanged,
      });
      setSyncResult(null);
      setErrorMsg("");
      setStatus("preview");
    },
    [leagueId],
  );

  const readDirectoryHandle = useCallback(
    async (
      dirHandle: ApcfDirectoryHandle,
      opts?: { requestPermission?: boolean; silentPermissionError?: boolean },
    ) => {
      if (opts?.requestPermission && typeof dirHandle.requestPermission === "function") {
        try {
          const perm = await dirHandle.requestPermission({ mode: "read" });
          if (perm !== "granted") {
            setErrorMsg(`Permission to read "${dirHandle.name}" was not granted.`);
            setStatus("idle");
            return;
          }
        } catch (err) {
          if (opts?.silentPermissionError) {
            setStatus("idle");
            return;
          }
          setErrorMsg(
            err instanceof Error
              ? err.message
              : `Permission check failed for "${dirHandle.name}".`,
          );
          setStatus("error");
          return;
        }
      }

      setStatus("reading");
      setErrorMsg("");

      try {
        const fileMap = new Map<string, Uint8Array>();
        for await (const [name, handle] of dirHandle.entries()) {
          if (handle.kind !== "file" || !APCF_NEEDED_FILE_RE.test(name) || !handle.getFile) {
            continue;
          }
          const file = await handle.getFile();
          fileMap.set(name, new Uint8Array(await file.arrayBuffer()));
        }

        await processParsedFolder(fileMap, dirHandle.name);
      } catch (err) {
        if (err instanceof DOMException && err.name === "NotFoundError") {
          await clearSavedApcfFolder(leagueId);
          setSavedHandle(null);
          setPreview(null);
          setErrorMsg(
            `Saved folder "${dirHandle.name}" could not be found — please select it again.`,
          );
          setStatus("error");
          return;
        }
        if (
          opts?.silentPermissionError &&
          err instanceof DOMException &&
          (err.name === "NotAllowedError" || err.name === "SecurityError")
        ) {
          setStatus("idle");
          return;
        }
        setPreview(null);
        setErrorMsg(err instanceof Error ? err.message : "Failed to read selected folder.");
        setStatus("error");
      }
    },
    [leagueId, processParsedFolder],
  );

  useEffect(() => {
    let cancelled = false;

    setPreview(null);
    setSyncResult(null);
    setErrorMsg("");
    setEditingYear(false);
    setStatus("idle");
    setSavedHandle(null);

    if (
      typeof window === "undefined" ||
      typeof (window as WindowWithDirPicker).showDirectoryPicker !== "function"
    ) {
      return;
    }

    (async () => {
      const handle = await loadSavedApcfFolder(leagueId);
      if (cancelled || !handle) return;

      if (typeof handle.queryPermission === "function") {
        try {
          const perm = await handle.queryPermission({ mode: "read" });
          if (cancelled) return;
          if (perm === "denied") {
            await clearSavedApcfFolder(leagueId);
            return;
          }
          setSavedHandle(handle);
          if (perm === "granted") {
            await readDirectoryHandle(handle, {
              requestPermission: false,
              silentPermissionError: true,
            });
          }
          return;
        } catch {
          // Fall through and surface saved handle button
        }
      }

      if (!cancelled) {
        setSavedHandle(handle);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [leagueId, readDirectoryHandle]);

  const handleUseSavedFolder = async () => {
    if (!savedHandle || status === "reading" || status === "syncing") return;
    await readDirectoryHandle(savedHandle, { requestPermission: true });
  };

  const handlePickFolder = async () => {
    if (status === "reading" || status === "syncing") return;

    const picker =
      typeof window !== "undefined"
        ? (window as WindowWithDirPicker).showDirectoryPicker
        : undefined;

    if (typeof picker === "function") {
      let dirHandle: ApcfDirectoryHandle;
      try {
        dirHandle = await picker({
          id: "apcf-season",
          mode: "read",
          ...(savedHandle ? { startIn: savedHandle } : {}),
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (savedHandle) {
          try {
            dirHandle = await picker({ id: "apcf-season", mode: "read" });
          } catch (retryErr) {
            if (retryErr instanceof DOMException && retryErr.name === "AbortError") {
              return;
            }
            // Embedded/restricted frames may throw SecurityError/NotAllowedError — fall back to <input webkitdirectory>.
            if (dirInputRef.current) {
              dirInputRef.current.click();
              return;
            }
            setPreview(null);
            setErrorMsg(
              retryErr instanceof Error ? retryErr.message : "Failed to open folder picker.",
            );
            setStatus("error");
            return;
          }
        } else {
          // Embedded/restricted frames may throw SecurityError/NotAllowedError — fall back to <input webkitdirectory>.
          if (dirInputRef.current) {
            dirInputRef.current.click();
            return;
          }
          setPreview(null);
          setErrorMsg(err instanceof Error ? err.message : "Failed to open folder picker.");
          setStatus("error");
          return;
        }
      }

      setSavedHandle(dirHandle);
      void saveApcfFolder(leagueId, dirHandle);
      await readDirectoryHandle(dirHandle);
      return;
    }

    dirInputRef.current?.click();
  };

  const handleFallbackFolderChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (selectedFiles.length === 0) return;

    setStatus("reading");
    setErrorMsg("");

    try {
      const fileMap = new Map<string, Uint8Array>();
      let folderName = "Selected Folder";

      for (const file of selectedFiles) {
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
        if (rel) {
          const parts = rel.split("/");
          if (parts[0]) folderName = parts[0];
          // Ignore files in nested subdirectories; APCF files live directly in the season folder.
          if (parts.length !== 2) continue;
        }
        if (!APCF_NEEDED_FILE_RE.test(file.name)) continue;
        fileMap.set(file.name, new Uint8Array(await file.arrayBuffer()));
      }

      await processParsedFolder(fileMap, folderName);
    } catch (err) {
      setPreview(null);
      setErrorMsg(err instanceof Error ? err.message : "Failed to read selected folder.");
      setStatus("error");
    }
  };

  const handleSync = async () => {
    if (status === "syncing" || !preview) return;

    const parsedYear = parseInt(seasonYear.trim(), 10);
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      setErrorMsg("Season year must be a 4-digit integer between 2000 and 2100.");
      setStatus("error");
      return;
    }

    const shouldSendPlayers = includePlayers && preview.bundle.players.available;
    const timeoutMs = shouldSendPlayers ? 75_000 : 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    setStatus("syncing");
    setErrorMsg("");

    try {
      const payload = {
        year: parsedYear,
        games: preview.bundle.games,
        standings: preview.bundle.standings,
        ...(shouldSendPlayers && preview.bundle.players.available
          ? { playersCsv: preview.bundle.players.playersCsv }
          : {}),
      };

      const res = await fetch("/api/admin/sync-apcf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || `Sync failed (${res.status}).`);
        setStatus("error");
        return;
      }

      if (shouldSendPlayers && preview.playersHash && data.players?.synced) {
        setStorageItem(
          `apcf-players-hash:${leagueId}:${preview.folderName}:${parsedYear}`,
          preview.playersHash,
        );
      }

      setSyncResult({
        year: data.year,
        schedule: data.schedule,
        standings: data.standings,
        players: data.players,
      });
      setStatus("done");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setErrorMsg("Sync timed out. Try unchecking Players or retry.");
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Network error during APCF sync.");
      }
      setStatus("error");
    } finally {
      clearTimeout(timer);
    }
  };

  const handleReset = () => {
    setPreview(null);
    setSyncResult(null);
    setErrorMsg("");
    setEditingYear(false);
    setStatus("idle");
  };

  const showSavedHeaderButtons = Boolean(savedHandle && (!preview || status === "done"));

  return (
    <section
      aria-labelledby="apcf-folder-sync-heading"
      className="bg-white rounded-[2rem] border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5"
    >
      <input
        ref={dirInputRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={handleFallbackFolderChange}
      />

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="bg-blue-50 p-2.5 rounded-xl text-blue-700 shrink-0 mt-0.5">
            <FolderSync size={22} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3
              id="apcf-folder-sync-heading"
              className="text-lg font-black uppercase italic tracking-tighter text-slate-900"
            >
              Sync Action! PC Football Folder
            </h3>
            <p className="text-xs font-medium text-slate-600 mt-0.5">
              Select your local season folder (e.g.{" "}
              <code className="font-mono text-slate-800 bg-slate-100 px-1.5 py-0.5 rounded break-all">
                C:\dksports-data\football\Seasons\GFL2026
              </code>
              ) to sync schedule, standings, rosters, and free agents directly without exporting CSVs.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {showSavedHeaderButtons && savedHandle ? (
            <>
              <button
                type="button"
                onClick={handleUseSavedFolder}
                disabled={status === "reading" || status === "syncing"}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
              >
                {status === "reading" ? (
                  <>
                    <RefreshCw size={15} className="animate-spin" aria-hidden="true" />
                    Reading {savedHandle.name}…
                  </>
                ) : (
                  <>
                    <FolderSync size={15} aria-hidden="true" />
                    Read {savedHandle.name}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handlePickFolder}
                disabled={status === "reading" || status === "syncing"}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50 text-xs font-black uppercase tracking-wider text-slate-700 flex items-center justify-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
              >
                <FolderOpen size={15} aria-hidden="true" />
                Choose Different Folder
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handlePickFolder}
              disabled={status === "reading" || status === "syncing"}
              className={`min-h-[44px] px-5 py-2.5 rounded-xl disabled:opacity-50 text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 ${
                preview && status !== "done"
                  ? "border border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
                  : "bg-slate-900 hover:bg-blue-700 text-white"
              }`}
            >
              {status === "reading" ? (
                <>
                  <RefreshCw size={15} className="animate-spin" aria-hidden="true" />
                  Reading Folder…
                </>
              ) : (
                <>
                  <FolderOpen size={15} aria-hidden="true" />
                  {preview ? "Choose Different Folder" : "Select APCF Folder"}
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-800"
        >
          <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {preview && status !== "done" && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-white rounded-xl border border-slate-200 px-3.5 py-2.5 min-w-0">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-600">Folder</p>
              <p className="font-mono font-bold text-slate-900 mt-0.5 truncate" title={preview.folderName}>
                {preview.folderName}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 px-3.5 py-2.5 min-w-0">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-600">Schedule &amp; Standings</p>
              <p className="font-bold text-slate-900 mt-0.5">
                {preview.bundle.games.length} games ({preview.bundle.playedCount} played, {preview.bundle.unplayedCount} unplayed) · {preview.bundle.teams.length} teams
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 px-3.5 py-2.5 min-w-0">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-600">Players (FB3 + AGENTS)</p>
              {preview.bundle.players.available ? (
                <p className="font-bold text-slate-900 mt-0.5">
                  {preview.bundle.players.rosteredCount} rostered + {preview.bundle.players.freeAgentCount} FA ({preview.bundle.players.totalCount} total)
                </p>
              ) : (
                <p className="font-semibold text-amber-700 mt-0.5">
                  Unavailable (missing {preview.bundle.players.missingFiles.slice(0, 3).join(", ")}
                  {preview.bundle.players.missingFiles.length > 3 ? ` +${preview.bundle.players.missingFiles.length - 3} more` : ""})
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pt-1">
            <div className="flex flex-wrap items-center gap-5">
              {editingYear ? (
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="apcf-season-year"
                    className="text-xs font-black uppercase tracking-wider text-slate-700"
                  >
                    Season Year
                  </label>
                  <input
                    id="apcf-season-year"
                    type="number"
                    min={2000}
                    max={2100}
                    value={seasonYear}
                    onChange={e => setSeasonYear(e.target.value)}
                    disabled={status === "syncing"}
                    className="w-24 min-h-[44px] px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => setEditingYear(false)}
                    disabled={status === "syncing"}
                    className="min-h-[44px] px-2.5 text-xs font-bold text-slate-600 hover:text-slate-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
                  >
                    Done
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 min-h-[44px]">
                  <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Season
                  </span>
                  <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-900">
                    {seasonYear}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingYear(true)}
                    disabled={status === "syncing"}
                    aria-label="Change season year"
                    className="min-h-[44px] px-2 text-xs font-semibold text-blue-700 hover:text-blue-800 hover:underline disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
                  >
                    Change
                  </button>
                </div>
              )}

              <label
                htmlFor="apcf-include-players"
                className={`flex items-center gap-2 text-xs font-bold select-none min-h-[44px] ${
                  preview.bundle.players.available
                    ? "text-slate-800 cursor-pointer"
                    : "text-slate-400 cursor-not-allowed"
                }`}
              >
                <input
                  id="apcf-include-players"
                  type="checkbox"
                  checked={includePlayers}
                  disabled={!preview.bundle.players.available || status === "syncing"}
                  onChange={e => setIncludePlayers(e.target.checked)}
                  className="w-4 h-4 rounded accent-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                />
                <span>
                  Include Players
                  {preview.bundle.players.available && preview.playersUnchanged && (
                    <span className="ml-1.5 text-slate-600 font-medium">
                      (unchanged since last browser sync — check to force)
                    </span>
                  )}
                </span>
              </label>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleReset}
                disabled={status === "syncing"}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50 text-xs font-bold text-slate-700 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSync}
                disabled={status === "syncing"}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-black uppercase tracking-wider flex items-center gap-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
              >
                {status === "syncing" ? (
                  <>
                    <RefreshCw size={15} className="animate-spin" aria-hidden="true" />
                    Syncing to GFL…
                  </>
                ) : (
                  <>
                    <FolderSync size={15} aria-hidden="true" />
                    Confirm &amp; Sync
                  </>
                )}
              </button>
            </div>
          </div>

          {status === "syncing" && (
            <p role="status" aria-live="polite" className="text-xs font-semibold text-blue-700">
              {includePlayers && preview.bundle.players.available
                ? "Uploading schedule, standings, and players — this can take up to a minute…"
                : "Uploading schedule and standings…"}
            </p>
          )}
        </div>
      )}

      {status === "done" && syncResult && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 space-y-2 text-xs text-emerald-900"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-black uppercase tracking-wider text-emerald-800">
              <CheckCircle2 size={17} className="text-emerald-600 shrink-0" aria-hidden="true" />
              <span>APCF Sync Complete ({syncResult.year})</span>
            </div>
            <button
              type="button"
              onClick={handleReset}
              className="min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              Done
            </button>
          </div>
          <ul className="space-y-1 font-medium">
            <li>
              <strong>Schedule:</strong> {syncResult.schedule.updated} updated, {syncResult.schedule.inserted} inserted, {syncResult.schedule.unchanged} unchanged
            </li>
            <li>
              <strong>Standings:</strong> {syncResult.standings.synced} updated, {syncResult.standings.unchanged} unchanged
            </li>
            <li>
              <strong>Players:</strong>{" "}
              {syncResult.players.synced
                ? `${syncResult.players.message} (IR restored: ${syncResult.players.irRestored})`
                : "Skipped"}
            </li>
          </ul>
        </div>
      )}
    </section>
  );
}
