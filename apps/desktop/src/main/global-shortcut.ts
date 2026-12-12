import { createLogger } from '@sim/logger'
import { globalShortcut } from 'electron'

const logger = createLogger('GlobalShortcut')

/** One system-wide shortcut, for one action. */
export class GlobalShortcut {
  private accelerator: string | null = null

  constructor(
    private readonly name: string,
    private readonly action: () => void
  ) {}

  /** Replaces the shortcut, or removes it with null. */
  bind(next: string | null): void {
    if (next === this.accelerator && (!next || globalShortcut.isRegistered(next))) return
    if (this.accelerator) globalShortcut.unregister(this.accelerator)
    this.accelerator = next
    if (next && !globalShortcut.register(next, this.action)) {
      logger.warn('Another app holds a shortcut', { name: this.name, shortcut: next })
    }
  }

  /** False while another app holds the shortcut, so pressing it never reaches Sim. */
  isAvailable(): boolean {
    return !this.accelerator || globalShortcut.isRegistered(this.accelerator)
  }
}
