/**
 * Lightweight keyboard input tracker.
 *
 * Tracks which keys are currently held and exposes a "just pressed" check
 * that consumes the event so trick triggers fire exactly once per press.
 */
export class Input {
  private readonly held = new Set<string>();
  private readonly pressed = new Set<string>();

  constructor(target: Window | HTMLElement = window) {
    const down = (event: KeyboardEvent) => {
      if (event.repeat) {
        return;
      }
      this.held.add(event.code);
      this.pressed.add(event.code);
    };
    const up = (event: KeyboardEvent) => {
      this.held.delete(event.code);
    };
    target.addEventListener('keydown', down as EventListener);
    target.addEventListener('keyup', up as EventListener);
    window.addEventListener('blur', () => {
      this.held.clear();
      this.pressed.clear();
    });
  }

  /**
   * Return true if the given `KeyboardEvent.code` is currently held.
   */
  isDown(code: string): boolean {
    return this.held.has(code);
  }

  /**
   * Return true if any of the given codes is currently held.
   */
  isAnyDown(codes: readonly string[]): boolean {
    return codes.some((code) => this.held.has(code));
  }

  /**
   * Return true once per physical keypress. Subsequent calls in the same
   * frame for the same code return false after the first call consumes it.
   */
  consumePress(code: string): boolean {
    if (this.pressed.has(code)) {
      this.pressed.delete(code);
      return true;
    }
    return false;
  }

  /**
   * Clear all transient press events. Called at the end of each frame.
   */
  endFrame(): void {
    this.pressed.clear();
  }
}
