const MINUTE = 60_000;

/** Schedule from completion so a slow check cannot skip the next interval. */
export class AppUpdateSchedule {
  private timer?: NodeJS.Timeout;
  private enabled = false;
  private checking = false;

  constructor(
    private readonly check: (manual: boolean) => Promise<void>,
    private readonly onError: (error: Error) => void,
  ) {}

  setEnabled(enabled: boolean, startup = false): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    clearTimeout(this.timer);
    if (!enabled || this.checking) return;
    if (startup) this.schedule(8_000);
    else void this.run(false);
  }

  async run(manual: boolean): Promise<void> {
    if (this.checking || (!manual && !this.enabled)) return;
    clearTimeout(this.timer);
    this.checking = true;
    let delay = 30 * MINUTE;
    try {
      await this.check(manual);
    } catch (error) {
      delay = 5 * MINUTE;
      this.onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.checking = false;
      if (this.enabled) this.schedule(delay);
    }
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => void this.run(false), delay);
  }
}
