import type { LaunchedProfile } from "@multizen/types";

/** One launch (including sync preparation) and one writer per profile.
 * The first caller chooses the engine mode. Later requests only attach. */
export class ProfileSessions {
  private readonly sessions = new Map<string, Promise<LaunchedProfile>>();
  private readonly closing = new Set<string>();

  constructor(
    private readonly start: (id: string, headless: boolean, signal?: AbortSignal) => Promise<LaunchedProfile>,
    private readonly isHeadless: (id: string) => boolean,
    private readonly show: (id: string) => Promise<void>,
  ) {}

  async launch(id: string, headless = false, signal?: AbortSignal): Promise<LaunchedProfile> {
    signal?.throwIfAborted();
    if (this.closing.has(id)) throw new Error("Profile is closing");
    let pending = this.sessions.get(id);
    if (!pending) {
      pending = this.start(id, headless, signal);
      this.sessions.set(id, pending);
      pending.catch(() => {
        if (this.sessions.get(id) === pending) this.sessions.delete(id);
      });
    }
    const result = await pending;
    signal?.throwIfAborted();
    if (this.closing.has(id) || this.sessions.get(id) !== pending) {
      throw new Error("Profile closed during launch");
    }
    if (!headless && this.isHeadless(id)) await this.show(id);
    return result;
  }

  closingProfile(id: string): void {
    this.closing.add(id);
  }

  closed(id: string): void {
    this.sessions.delete(id);
    this.closing.delete(id);
  }
}
