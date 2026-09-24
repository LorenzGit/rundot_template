import { getRunCapabilities, readAppStorage, writeAppStorage } from "../sdk/runSdk.ts";
import { store, type AppState, type PendingPurchaseIntentSnapshot } from "../state/store.ts";

const SAVE_KEY = "rundot_template-save";
const LEGACY_SAVE_KEYS = ["template-pixi-webgpu-save", "template-pixi-webgpu.save"] as const;
export const SAVE_VERSION = 4;

export interface GameSaveV3 {
    version: 4;
    settings: Pick<
        AppState,
        | "musicEnabled"
        | "musicVolume"
        | "sfxEnabled"
        | "sfxVolume"
        | "notificationsEnabled"
        | "notificationsOptOut"
        | "notificationsConsent"
        | "hapticsEnabled"
        | "reducedMotion"
        | "locale"
        | "quality"
    >;
    progress: Pick<AppState, "score" | "bestScore" | "coins" | "level" | "totalPlays">;
    retention: Pick<
        AppState,
        | "dailyRewardLastClaimDay"
        | "dailyRewardStreak"
        | "dailyRewardClaimIds"
        | "dailyQuestDay"
        | "dailyQuestProgress"
        | "dailyQuestClaimIds"
        | "analyticsFunnelMarks"
    >;
    /** v3: interrupted-checkout intent and the last authoritative ownership read */
    commerce: Pick<AppState, "pendingPurchaseIntent" | "ownedProductIds">;
}

/** "unavailable": RUN storage could not be read; defaults are in memory but never written to the cloud. */
export type SaveSource = "run" | "local" | "defaults" | "unavailable";

function readLocalSave(): { key: string; value: string } | null {
    try {
        for (const key of [SAVE_KEY, ...LEGACY_SAVE_KEYS]) {
            const value = window.localStorage.getItem(key);
            if (value !== null) return { key, value };
        }
        return null;
    } catch (error) {
        console.warn("[save] local fallback read failed", error);
        return null;
    }
}

function clamp01(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
    return typeof value === "boolean" ? value : fallback;
}

function enumOr<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
    return typeof value === "string" && allowed.includes(value as T) ? (value as T) : fallback;
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(number))) : fallback;
}

function dayKeyOrNull(value: unknown): string | null {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function recentStrings(value: unknown, limit: number): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is string => typeof entry === "string" && entry.length <= 160).slice(-limit);
}

function productIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((entry): entry is string => typeof entry === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(entry))
        .slice(0, 64);
}

/** A malformed intent is dropped whole: a partial one could never reconcile. */
function pendingIntentOrNull(value: unknown): PendingPurchaseIntentSnapshot | null {
    if (!value || typeof value !== "object") return null;
    const intent = value as Partial<PendingPurchaseIntentSnapshot>;
    return typeof intent.productId === "string" &&
        intent.productId.length > 0 &&
        typeof intent.catalogItemId === "string" &&
        intent.catalogItemId.length > 0 &&
        typeof intent.idempotencyKey === "string" &&
        intent.idempotencyKey.length > 0 &&
        intent.idempotencyKey.length <= 160 &&
        Number.isFinite(intent.startedAt)
        ? {
              productId: intent.productId,
              catalogItemId: intent.catalogItemId,
              idempotencyKey: intent.idempotencyKey,
              startedAt: nonNegativeInteger(intent.startedAt),
          }
        : null;
}

function snapshot(): GameSaveV3 {
    const state = store.get();
    return {
        version: SAVE_VERSION,
        settings: {
            musicEnabled: state.musicEnabled,
            musicVolume: state.musicVolume,
            sfxEnabled: state.sfxEnabled,
            sfxVolume: state.sfxVolume,
            notificationsEnabled: state.notificationsEnabled,
            notificationsOptOut: state.notificationsOptOut,
            notificationsConsent: state.notificationsConsent,
            hapticsEnabled: state.hapticsEnabled,
            reducedMotion: state.reducedMotion,
            locale: state.locale,
            quality: state.quality,
        },
        progress: {
            score: state.score,
            bestScore: state.bestScore,
            coins: state.coins,
            level: state.level,
            totalPlays: state.totalPlays,
        },
        retention: {
            dailyRewardLastClaimDay: state.dailyRewardLastClaimDay,
            dailyRewardStreak: state.dailyRewardStreak,
            dailyRewardClaimIds: state.dailyRewardClaimIds,
            dailyQuestDay: state.dailyQuestDay,
            dailyQuestProgress: state.dailyQuestProgress,
            dailyQuestClaimIds: state.dailyQuestClaimIds,
            analyticsFunnelMarks: state.analyticsFunnelMarks,
        },
        commerce: {
            pendingPurchaseIntent: state.pendingPurchaseIntent,
            ownedProductIds: state.ownedProductIds,
        },
    };
}

function migrate(raw: unknown): GameSaveV3 | null {
    if (!raw || typeof raw !== "object") return null;
    const candidate = raw as Omit<Partial<GameSaveV3>, "version"> & { version?: number };
    if (
        (candidate.version !== 1 &&
            candidate.version !== 2 &&
            candidate.version !== 3 &&
            candidate.version !== SAVE_VERSION) ||
        !candidate.settings ||
        !candidate.progress
    )
        return null;
    const defaults = snapshot();
    const retention =
        candidate.retention && typeof candidate.retention === "object" ? candidate.retention : defaults.retention;
    // v2 → v3 back-fill: older saves simply have no commerce record yet.
    const commerce =
        candidate.commerce && typeof candidate.commerce === "object" ? candidate.commerce : defaults.commerce;
    return {
        version: SAVE_VERSION,
        settings: {
            musicEnabled: booleanOr(candidate.settings.musicEnabled, defaults.settings.musicEnabled),
            musicVolume: clamp01(candidate.settings.musicVolume, defaults.settings.musicVolume),
            sfxEnabled: booleanOr(candidate.settings.sfxEnabled, defaults.settings.sfxEnabled),
            sfxVolume: clamp01(candidate.settings.sfxVolume, defaults.settings.sfxVolume),
            hapticsEnabled: booleanOr(candidate.settings.hapticsEnabled, defaults.settings.hapticsEnabled),
            reducedMotion: booleanOr(candidate.settings.reducedMotion, defaults.settings.reducedMotion),
            locale: enumOr(
                candidate.settings.locale,
                ["English", "PortugueseBR", "SpanishLA"] as const,
                defaults.settings.locale,
            ),
            quality: enumOr(candidate.settings.quality, ["high", "low"] as const, defaults.settings.quality),
            notificationsConsent: enumOr(
                candidate.settings.notificationsConsent,
                ["unknown", "granted", "denied"] as const,
                defaults.settings.notificationsConsent,
            ),
            // Additive back-fill: saves written before the opt-out existed have
            // no field, and "absent" must mean "has not opted out" — defaulting
            // the other way would re-silence every existing player.
            notificationsOptOut: booleanOr(candidate.settings.notificationsOptOut, false),
            // Restored only so Settings paints something sane before the boot
            // probe lands; runtimeServices re-derives it from the live host
            // permission on the first refresh.
            notificationsEnabled: booleanOr(candidate.settings.notificationsEnabled, false),
        },
        progress: {
            score: nonNegativeInteger(candidate.progress.score),
            // Additive back-fill: older saves have no bestScore, so seed it
            // from the last run's score rather than losing the record entirely.
            bestScore: Math.max(
                nonNegativeInteger(candidate.progress.bestScore),
                nonNegativeInteger(candidate.progress.score),
            ),
            coins: nonNegativeInteger(candidate.progress.coins),
            level: Math.max(1, nonNegativeInteger(candidate.progress.level, 1)),
            totalPlays: nonNegativeInteger(candidate.progress.totalPlays),
        },
        retention: {
            dailyRewardLastClaimDay: dayKeyOrNull(retention.dailyRewardLastClaimDay),
            dailyRewardStreak: nonNegativeInteger(retention.dailyRewardStreak),
            dailyRewardClaimIds: recentStrings(retention.dailyRewardClaimIds, 90),
            dailyQuestDay: dayKeyOrNull(retention.dailyQuestDay),
            dailyQuestProgress:
                retention.dailyQuestProgress && typeof retention.dailyQuestProgress === "object"
                    ? Object.fromEntries(
                          Object.entries(retention.dailyQuestProgress)
                              .filter(
                                  ([key, value]) =>
                                      ["bounces", "plays", "coins"].includes(key) &&
                                      typeof value === "number" &&
                                      Number.isFinite(value),
                              )
                              .map(([key, value]) => [key, nonNegativeInteger(value)]),
                      )
                    : {},
            dailyQuestClaimIds: recentStrings(retention.dailyQuestClaimIds, 180),
            analyticsFunnelMarks: recentStrings(retention.analyticsFunnelMarks, 160),
        },
        commerce: {
            pendingPurchaseIntent: pendingIntentOrNull(commerce.pendingPurchaseIntent),
            ownedProductIds: productIds(commerce.ownedProductIds),
        },
    };
}

function parse(raw: string | null): GameSaveV3 | null {
    if (!raw) return null;
    try {
        return migrate(JSON.parse(raw));
    } catch {
        return null;
    }
}

function apply(save: GameSaveV3): void {
    const runtimeMarks = store.get().analyticsFunnelMarks;
    store.patch({
        ...save.settings,
        ...save.progress,
        ...save.retention,
        analyticsFunnelMarks: [...new Set([...save.retention.analyticsFunnelMarks, ...runtimeMarks])],
        ...save.commerce,
    });
}

let lastSaved = "";
let pendingSave: string | null = null;
let flushInFlight: Promise<boolean> | null = null;
let scheduledFlushTimer = 0;

/**
 * Remote-write guard. A failed or timed-out RUN storage read is not a new
 * player: writing defaults then would replace the real cloud save. Remote
 * writes stay blocked until one read has succeeded. "blocked" means the cloud
 * holds a save from a newer build, which this build must never overwrite.
 */
type RemoteState = "unverified" | "verified" | "blocked";
let remoteState: RemoteState = "unverified";
let verifyInFlight: Promise<void> | null = null;
let verifyRetryTimer = 0;
const VERIFY_RETRY_MS = [2_000, 4_000, 8_000, 15_000, 30_000] as const;

function usesRunStorage(): boolean {
    const capabilities = getRunCapabilities();
    return capabilities.host && !capabilities.mock;
}

function isNewerSave(raw: string): boolean {
    try {
        const version = (JSON.parse(raw) as { version?: unknown } | null)?.version;
        return typeof version === "number" && version > SAVE_VERSION;
    } catch {
        return false;
    }
}

type RemoteRead = "found" | "empty" | "failed" | "newer";

async function readRemote(): Promise<RemoteRead> {
    for (const key of [SAVE_KEY, ...LEGACY_SAVE_KEYS]) {
        const remote = await readAppStorage(key);
        if (!remote.ok) return "failed";
        if (remote.value === null) continue;
        const save = parse(remote.value);
        if (!save) {
            if (isNewerSave(remote.value)) return "newer";
            // Unreadable, not newer: keep a copy before it can be replaced.
            console.warn(`[save] unreadable remote save under "${key}"; backing it up`);
            await writeAppStorage(`${SAVE_KEY}-unreadable-backup`, remote.value);
            continue;
        }
        apply(save);
        lastSaved = JSON.stringify(snapshot());
        if (key !== SAVE_KEY) await writeAppStorage(SAVE_KEY, lastSaved);
        return "found";
    }
    return "empty";
}

function settleRemote(result: RemoteRead): void {
    if (result === "failed") return;
    remoteState = result === "newer" ? "blocked" : "verified";
    if (result === "newer") console.warn("[save] cloud save is from a newer build; cloud writes disabled");
}

/**
 * Retry the read in the background. flush() never awaits this: a caller that
 * reverts on a failed flush must not revert against a freshly applied save.
 */
function verifyRemote(attempt = 0): void {
    if (remoteState !== "unverified" || verifyInFlight || verifyRetryTimer) return;
    verifyInFlight = (async () => {
        if (usesRunStorage()) settleRemote(await readRemote());
    })().finally(() => {
        verifyInFlight = null;
        if (remoteState !== "unverified" || attempt >= VERIFY_RETRY_MS.length) return;
        verifyRetryTimer = window.setTimeout(() => {
            verifyRetryTimer = 0;
            verifyRemote(attempt + 1);
        }, VERIFY_RETRY_MS[attempt]);
    });
}

async function persist(serialized: string): Promise<boolean> {
    if (usesRunStorage()) return writeAppStorage(SAVE_KEY, serialized);
    try {
        window.localStorage.setItem(SAVE_KEY, serialized);
        return true;
    } catch (error) {
        console.warn("[save] local fallback write failed", error);
        return false;
    }
}

export const saveSystem = {
    async load(): Promise<SaveSource> {
        if (!usesRunStorage()) {
            const stored = readLocalSave();
            const save = parse(stored?.value ?? null);
            if (save) apply(save);
            lastSaved = JSON.stringify(snapshot());
            if (save && stored?.key !== SAVE_KEY) {
                try {
                    window.localStorage.setItem(SAVE_KEY, lastSaved);
                } catch (error) {
                    console.warn("[save] local key migration failed", error);
                }
            }
            return save ? "local" : "defaults";
        }

        const result = await readRemote();
        settleRemote(result);
        if (result === "found") return "run";
        lastSaved = JSON.stringify(snapshot());
        if (result === "failed") {
            console.warn("[save] cloud save unreadable at boot; cloud writes paused until a read succeeds");
            verifyRemote();
            return "unavailable";
        }
        return "defaults";
    },

    /**
     * Debounced flush for high-frequency gameplay writes (per-bounce quest
     * progress). Coalesces a burst into one write; an explicit flush() —
     * lifecycle, claims, settings — always runs immediately and absorbs any
     * pending schedule.
     */
    scheduleFlush(delayMs = 2_000): void {
        if (scheduledFlushTimer) return;
        scheduledFlushTimer = window.setTimeout(() => {
            scheduledFlushTimer = 0;
            void saveSystem.flush();
        }, delayMs);
    },

    async flush(): Promise<boolean> {
        if (scheduledFlushTimer) {
            window.clearTimeout(scheduledFlushTimer);
            scheduledFlushTimer = 0;
        }
        if (usesRunStorage() && remoteState !== "verified") {
            // Never write over a cloud save this session has not read. A host
            // that attached after load() lands here too.
            verifyRemote();
            return false;
        }
        const serialized = JSON.stringify(snapshot());
        if (serialized === lastSaved && pendingSave === null) return true;
        pendingSave = serialized;
        if (flushInFlight) return flushInFlight;

        // Serialize remote writes and coalesce rapid settings/gameplay changes.
        // An older, slower RPC can never complete after and overwrite a newer one.
        flushInFlight = (async () => {
            let allSucceeded = true;
            while (pendingSave !== null) {
                const next = pendingSave;
                pendingSave = null;
                if (next === lastSaved) continue;
                const saved = await persist(next);
                if (saved) lastSaved = next;
                else allSucceeded = false;
            }
            return allSucceeded;
        })().finally(() => {
            flushInFlight = null;
        });
        return flushInFlight;
    },
};
