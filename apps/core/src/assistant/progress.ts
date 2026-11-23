// What a turn shows while Silas works (#210), for a door that shows an answer as it is written.
// The assistant hands it over and each door decides how to show it (ADR-0022); a caller that
// doesn't ask for it gets the answer once, as before. Only the answer's own text comes through,
// and while tools run only the names of their portals: never a tool's input or result.

export type TurnProgress =
  /**
   * The answer so far: what this round's reply would say if it ended now. A new round (after
   * tools, or a retry on another model) starts again from its first words.
   */
  | { kind: 'text'; text: string }
  /** Tools are running: the names of their portals, in order and each once; none for core's own. */
  | { kind: 'tools'; portals: string[] }

/** Hears a turn's progress. One that throws hears no more of that turn; the turn goes on. */
export type ProgressListener = (progress: TurnProgress) => void

/** What a door that asks between answers reads of a running turn: portals' names only. */
export interface TurnNow {
  running: boolean
  /** The portals of the latest tools the turn ran; none before its first or for core's own. */
  portals: string[]
}

/**
 * The desktop prompt's running turn, as its row asks for it while it waits (#1070). It keeps the
 * latest `tools` progress and nothing of the answer: a text round leaves it as it was. A turn that
 * started after another hides the older one's progress, and the last to end clears it.
 */
export class TurnWatch {
  #running = 0
  #latest = 0
  #portals: string[] = []

  /** Runs one turn, hearing its tools' portals until it ends. */
  async watch<T>(turn: (onProgress: ProgressListener) => Promise<T>): Promise<T> {
    const mine = ++this.#latest
    this.#running++
    this.#portals = []
    try {
      return await turn((p) => {
        if (p.kind === 'tools' && mine === this.#latest) this.#portals = [...p.portals]
      })
    } finally {
      this.#running--
      if (this.#running === 0 || mine === this.#latest) this.#portals = []
    }
  }

  now(): TurnNow {
    return { running: this.#running > 0, portals: [...this.#portals] }
  }
}

/** A short line for while tools run, from the portals' names only: "Checking Meals…". */
export function workingLine(portals: readonly string[]): string {
  const last = portals.at(-1)
  if (last === undefined) return 'Working…'
  const rest = portals.slice(0, -1)
  return `Checking ${rest.length === 0 ? last : `${rest.join(', ')} and ${last}`}…`
}
