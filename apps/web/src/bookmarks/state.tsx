// Shared per-session bookmark state (LLD 8 sections 3.1 and 7; 10.6): one lazy listener on the player's own saves doc,
// pending per card key, and rejection copy. State only changes from the authoritative `saves` snapshot, never optimistically.
import { cardKey, type GameViewLoose } from "@dc/contracts";
import { useEffect } from "react";
import { probeAppCheck } from "../app/blocked";
import { useGameSession, type GameSession, type Snap } from "../game/GameSession";
import { backoffMs, codeOf, isClientOutdated } from "../lib/retryPolicy";
import { createStore, useStore } from "../lib/store";
import { blockApp, markNeedsLink, sessionStore } from "../session/sessionStore";
import type { LazyKey } from "../i18n/lazyCopy";
import { savedKeys, savesPath } from "./model";

export type SaveError = { key: LazyKey; params?: Record<string, string | number> };
type SavesState = {
  cards: ReadonlySet<string>;
  pending: ReadonlySet<string>;
  errors: ReadonlyMap<string, SaveError>;
  loaded: boolean;
};

/** Whether this session may save and read the viewer's own saves doc: a seat, or a seated host. */
export function canBookmark(session: Pick<GameSession, "kind">, view: GameViewLoose | null): boolean {
  if (view === null || view.kind !== "live" || view.audience !== "player") return false;
  return session.kind === "seat" || session.kind === "host";
}

type Rejection = { reason: string; detail?: string | undefined; retryAfterMs?: number | undefined };

function rejectionCopy(response: Rejection): SaveError {
  switch (response.reason) {
    case "CONTENT_REJECTED":
      switch (response.detail) {
        case "EMPTY": return { key: "bookmark.contentEmpty" };
        case "TOO_LONG": return { key: "bookmark.contentTooLong" };
        case "INVALID_CHARS": return { key: "bookmark.contentChars" };
        case "PROFANITY": return { key: "bookmark.contentProfanity" };
        default: return { key: "bookmark.content" };
      }
    case "RATE_LIMITED":
      return { key: "bookmark.rateLimited", params: { seconds: Math.max(1, Math.ceil((response.retryAfterMs ?? 1000) / 1000)) } };
    case "NOT_AUTHORIZED": return { key: "bookmark.unauthorized" };
    case "NOT_FOUND": return { key: "bookmark.notFound" };
    case "INVALID_ARGUMENT": return { key: "bookmark.invalid" };
    default: return { key: "bookmark.failed" };
  }
}

function thrownCopy(error: unknown): SaveError {
  if (isClientOutdated(error)) {
    blockApp("outdated");
    return { key: "bookmark.outdated" };
  }
  if (codeOf(error) === "functions/unauthenticated") return { key: "bookmark.signIn" };
  return { key: "bookmark.failed" };
}

export class SavesController {
  readonly store = createStore<SavesState>({ cards: new Set(), pending: new Set(), errors: new Map(), loaded: false });
  private refs = 0;
  private offStore: (() => void) | undefined;
  private offAbort: (() => void) | undefined;
  private detach: (() => void) | undefined;
  private retryCancel: (() => void) | undefined;
  private waiting = false;
  private attempt = 0;
  private token = 0;

  constructor(private readonly session: GameSession) {}

  /** Keeps the one shared listener alive while at least one control is mounted. */
  retain(): () => void {
    if (this.refs++ === 0) this.activate();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.refs--;
      if (this.refs === 0) this.deactivate();
    };
  }

  private activate(): void {
    if (this.session.signal.aborted) return;
    this.offStore = this.session.store.subscribe(() => this.reconcile());
    const onAbort = () => {
      this.stopListening();
      this.offStore?.();
      this.offStore = undefined;
      this.offAbort = undefined;
    };
    this.session.signal.addEventListener("abort", onAbort, { once: true });
    this.offAbort = () => this.session.signal.removeEventListener("abort", onAbort);
    this.reconcile();
  }

  private deactivate(): void {
    this.offStore?.();
    this.offStore = undefined;
    this.offAbort?.();
    this.offAbort = undefined;
    this.stopListening();
  }

  private wants(): boolean {
    return this.refs > 0 && !this.session.signal.aborted && canBookmark(this.session, this.session.store.get().view);
  }

  private reconcile(): void {
    if (!this.wants()) {
      this.stopListening();
      return;
    }
    if (this.detach || this.waiting || this.retryCancel) return;
    const token = ++this.token;
    this.waiting = true;
    void this.session.ownerUid().then((uid) => {
      if (token !== this.token) return;
      this.waiting = false;
      if (!uid || !this.wants() || this.detach) return;
      this.detach = this.session.listen(
        savesPath(this.session.gameId, uid),
        (snap) => this.apply(snap),
        () => this.retry(),
      );
    });
  }

  private stopListening(): void {
    this.token++;
    this.waiting = false;
    this.retryCancel?.();
    this.retryCancel = undefined;
    this.detach?.();
    this.detach = undefined;
  }

  private apply(snap: Snap): void {
    this.attempt = 0;
    this.store.set({ cards: snap.exists ? savedKeys(snap.data) : new Set(), loaded: true });
  }

  /** Detach a failed listener, keep the last state (not loaded/empty), and retry with backoff while still wanted. */
  private retry(): void {
    this.detach?.();
    this.detach = undefined;
    this.waiting = false;
    if (!this.wants()) return;
    const token = this.token;
    const delay = backoffMs(this.attempt++);
    this.retryCancel = this.session.after(delay, () => {
      this.retryCancel = undefined;
      if (token !== this.token || !this.wants()) return;
      this.reconcile();
    });
  }

  /** Sends one `saveCard` for the card's current authoritative state; pressed state changes only on a saves snapshot. */
  async toggle(text: string): Promise<void> {
    const key = cardKey(text);
    if (key === "" || this.session.signal.aborted || sessionStore.get().blocked) return;
    const current = this.store.get();
    if (current.pending.has(key)) return;
    const saved = !current.cards.has(key);
    this.store.set((s) => {
      const pending = new Set(s.pending);
      pending.add(key);
      const errors = new Map(s.errors);
      errors.delete(key);
      return { ...s, pending, errors };
    });
    const request = { gameId: this.session.gameId, text, saved };
    const signal = this.session.signal;
    let response: Awaited<ReturnType<GameSession["saveCard"]>>;
    try {
      try {
        response = await this.session.saveCard(request);
      } catch (error) {
        if (signal.aborted || codeOf(error) !== "functions/unauthenticated") throw error;
        await this.session.refreshTokens().catch(() => {});
        if (signal.aborted) return this.finish(key);
        try {
          response = await this.session.saveCard(request);
        } catch (again) {
          if (signal.aborted || codeOf(again) !== "functions/unauthenticated") throw again;
          const token = () => this.session.appCheckToken().catch((e: unknown) => (signal.aborted ? undefined : Promise.reject(e)));
          if (!(await probeAppCheck(token)) || signal.aborted) return this.finish(key);
          await this.seatRefused();
          return this.finish(key, { key: "bookmark.signIn" });
        }
      }
    } catch (error) {
      return this.finish(key, signal.aborted ? undefined : thrownCopy(error));
    }
    if (!response.ok && response.reason === "NOT_AUTHORIZED") void this.seatRefused(response.detail);
    this.finish(key, response.ok ? undefined : rejectionCopy(response));
  }

  /** Mirrors `onNotAuthorized` (§3.3): seat_revoked is direct; no detail probes the seat; a host is never probed. */
  private async seatRefused(detail?: string): Promise<void> {
    if (this.session.kind !== "seat" || this.session.signal.aborted) return;
    if (detail === "seat_revoked") {
      markNeedsLink(this.session.gameId, "revoked");
      return;
    }
    if (detail === undefined && (await this.session.probeSeat()) === "revoked" && !this.session.signal.aborted) {
      markNeedsLink(this.session.gameId, "revoked");
    }
  }

  private finish(key: string, error?: SaveError): void {
    this.store.set((s) => {
      const pending = new Set(s.pending);
      pending.delete(key);
      if (error !== undefined) {
        const errors = new Map(s.errors);
        errors.set(key, error);
        return { ...s, pending, errors };
      }
      return { ...s, pending };
    });
  }
}

const controllers = new WeakMap<GameSession, SavesController>();
export function controllerFor(session: GameSession): SavesController {
  let controller = controllers.get(session);
  if (!controller) {
    controller = new SavesController(session);
    controllers.set(session, controller);
  }
  return controller;
}

export function useSaves(enabled = true): SavesController {
  const session = useGameSession();
  const controller = controllerFor(session);
  useEffect(() => (enabled ? controller.retain() : undefined), [controller, enabled]);
  return controller;
}

/** For the seat leave confirm (V7): whether the saves doc is loaded and how many cards it holds. */
export function useSavedCards(enabled = true): { loaded: boolean; count: number } {
  const controller = useSaves(enabled);
  const loaded = useStore(controller.store, (s) => s.loaded);
  const count = useStore(controller.store, (s) => s.cards.size);
  return { loaded, count };
}
