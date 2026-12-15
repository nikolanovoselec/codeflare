import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

// The extension fallback seeds absent settings; entrypoint owns startup enforcement.
const defaults = {
  "mode": "auto",
  "summaryThinkingLevel": "low",
  "autoTrigger": true,
  "autoTriggerStrategy": "background",
  "minContextPercent": 75,
  "prepareContextPercent": 70,
  "maxContextTokens": 0,
  "maxLlmCalls": 4,
  "maxLatencyMs": 240000,
  "autoTriggerTimeoutMs": 240000,
  "requireApproval": true,
  "backupEnabled": false,
  "zeroCallEnabled": false,
  "contextHygieneEnabled": true,
  "contextGraphEnabled": false,
  "contextNavigationEnabled": false,
  "contextRecallEnabled": false,
  "contextPivotEnabled": false,
  "contextAnchorCacheEnabled": false,
  "contextAnchorStatusEnabled": false,
  "contextGuidanceEnabled": false,
  "promptCacheRoutingEnabled": false,
  "onlineDamageMonitor": true,
  "artifactOffloadEnabled": true,
  "scrubSecrets": true,
  "scrubPii": false,
  "adaptiveDamageFeedback": true,
  "showStatus": false,
  "agentToolAccess": "disabled",
  "toolLoading": "off"
};

// Complete canonical settings for pi-smart-compact 10.9.0. Null model selectors
// inherit the session model; an empty backup path resolves under the active home.
const startupProfile = {
  mode: "auto", profile: "balanced",
  profiles: {
    light: { summaryBudgetTokens: 10000, keepRecentTokens: 30000, minChunkTokens: 800, maxChunkTokens: 12000, singlePassMaxTokens: 40000, batchMaxTokens: 30000 },
    balanced: { summaryBudgetTokens: 6000, keepRecentTokens: 20000, minChunkTokens: 500, maxChunkTokens: 8000, singlePassMaxTokens: 30000, batchMaxTokens: 24000 },
    aggressive: { summaryBudgetTokens: 3000, keepRecentTokens: 10000, minChunkTokens: 300, maxChunkTokens: 6000, singlePassMaxTokens: 20000, batchMaxTokens: 18000 },
  },
  summaryModel: null, segmentationModel: null, verificationModel: null,
  summaryThinkingLevel: "low", segmentationThinkingLevel: "low",
  agentToolAccess: "inherit", toolLoading: "lazy", autoTrigger: true, showStatus: false,
  autoTriggerStrategy: "background", autoTriggerTimeoutMs: 300000,
  backupEnabled: false, backupDir: "", minContextPercent: 75, prepareContextPercent: 70,
  maxContextTokens: 0, requireApproval: false, scrubSecrets: true, scrubPii: false,
  maxLlmCalls: 10, maxLlmInputTokens: 0, codexMaxCallMs: 0, maxLatencyMs: 0,
  pendingTtlMs: 300000, pendingFingerprintTtlMs: 0, focusWeighting: true,
  zeroCallEnabled: false, contextGraphEnabled: true, compactionEngines: ["eesv"], memoryBackend: "local",
  hindsightBaseUrl: null, hindsightBankId: null, hindsightApiKeyEnv: null, hindsightTimeoutMs: 12000,
  hindsightRecallMaxTokens: 2048, mnemopiDataDir: null, visualArchiveEnabled: false, artifactOffloadEnabled: true,
  contextHygieneEnabled: true, contextPressureOnly: true, providerContextEditing: "off",
  autoTrimBreakEvenRequests: 24, autoTrimMinSavingChars: 16384, contextNavigationEnabled: true,
  contextRecallEnabled: true, contextPivotEnabled: true, contextAnchorCacheEnabled: true,
  contextAnchorStatusEnabled: false, contextGuidanceEnabled: true, promptCacheRoutingEnabled: false,
  telemetryChannel: "stable", adaptiveDamageFeedback: true, onlineDamageMonitor: true, pinPaths: [],
};

function stat(path: string) {
  try { return lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function configureSmartCompact(agentDir: string, enforceStartupProfile = false): boolean {
  const settingsPath = join(agentDir, "settings.json");
  const lockPath = `${settingsPath}.lock`;
  let locked = false;
  let temporaryPath: string | undefined;
  let output: number | undefined;
  try {
    if (!isAbsolute(agentDir)) return false;
    // Do not follow a symlink in the directory chain or at settings.json.
    for (let path = resolve(agentDir); ; path = dirname(path)) {
      const info = stat(path);
      if (info && !info.isDirectory()) return false;
      if (dirname(path) === path) break;
    }
    mkdirSync(resolve(agentDir), { recursive: true, mode: 0o700 });
    // Pi/package writers use this lock directory. Never steal an occupied lock,
    // including a regular file or symlink, and never remove a lock we did not take.
    mkdirSync(lockPath, { mode: 0o700 });
    locked = true;

    const previous = stat(settingsPath);
    let settings: unknown = {};
    if (previous) {
      if (!previous.isFile()) return false;
      const input = openSync(settingsPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = fstatSync(input);
        if (!opened.isFile() || opened.dev !== previous.dev || opened.ino !== previous.ino) return false;
        settings = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(input)));
      } finally { closeSync(input); }
    }
    if (!isObject(settings)) return false;
    const hasCanonical = Object.hasOwn(settings, "smartCompact");
    const hasLegacy = Object.hasOwn(settings, "semanticCompact");
    if (!enforceStartupProfile && ((hasCanonical && !isObject(settings.smartCompact))
      || (hasLegacy && !isObject(settings.semanticCompact)))) return false;
    let changed = false;
    if (enforceStartupProfile) {
      if (hasLegacy || JSON.stringify(settings.smartCompact) !== JSON.stringify(startupProfile)) {
        settings.smartCompact = { ...startupProfile };
        delete settings.semanticCompact;
        changed = true;
      }
    } else if (!hasCanonical && !hasLegacy) {
      settings.smartCompact = { ...defaults };
      changed = true;
    }

    // Package discovery has already happened when a factory runs. Repair only
    // persisted registrations for the next discovery; never force a reload.
    const sourceOf = (entry: unknown): string | undefined => typeof entry === "string" ? entry
      : isObject(entry) && typeof entry.source === "string" ? entry.source : undefined;
    if (Array.isArray(settings.packages) && settings.packages.some(entry =>
      /^npm:pi-smart-compact(?:@[^/]+)?$/.test(sourceOf(entry) ?? ""))) {
      const legacy = "packages/pi-smart-compact-10.6.2";
      const packages = settings.packages.filter(entry => {
        const source = sourceOf(entry);
        return source !== `./${legacy}` && source !== join(agentDir, legacy);
      });
      if (packages.length !== settings.packages.length) {
        settings.packages = packages;
        changed = true;
      }
    }
    if (!changed) return true;

    const mode = previous ? previous.mode & 0o777 : 0o600;
    const candidate = join(agentDir, `.settings.json.${randomUUID()}.tmp`);
    output = openSync(candidate, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    temporaryPath = candidate;
    writeFileSync(output, `${JSON.stringify(settings, null, 2)}\n`);
    fchmodSync(output, mode);
    fsyncSync(output);
    closeSync(output);
    output = undefined;

    // Refuse a target changed by a non-cooperating writer while we held the lock.
    const current = stat(settingsPath);
    if (previous ? !current || !current.isFile() || current.dev !== previous.dev
      || current.ino !== previous.ino || current.size !== previous.size
      || current.mtimeMs !== previous.mtimeMs || current.ctimeMs !== previous.ctimeMs : current) return false;
    renameSync(temporaryPath, settingsPath);
    temporaryPath = undefined;
    return true;
  } catch {
    // Settings may contain credentials; never log contents or parse errors.
    return false;
  } finally {
    if (output !== undefined) try { closeSync(output); } catch { /* Already closed. */ }
    if (temporaryPath) try { unlinkSync(temporaryPath); } catch { /* Preserve the original on failure. */ }
    if (locked) try { rmdirSync(lockPath); } catch { /* Do not remove anything placed inside the lock. */ }
  }
}

export default function smartCompactConfig(_pi: unknown): void {
  configureSmartCompact(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"));
}
