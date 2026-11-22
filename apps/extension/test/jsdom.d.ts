// The little of jsdom the act tests use (it ships no types of its own).
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string; runScripts?: 'outside-only' })
    readonly window: Window & typeof globalThis & { eval(code: string): unknown }
  }
}
