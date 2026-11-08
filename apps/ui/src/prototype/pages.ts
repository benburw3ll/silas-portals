/** The hub's six pages, as Hub.tsx lists them (its PAGES stays private to it). */
export const PAGES = [
  { id: 'widgets', label: 'Widgets' },
  { id: 'usage', label: 'Usage' },
  { id: 'automations', label: 'Automations' },
  { id: 'assistant', label: 'Assistant' },
  { id: 'settings', label: 'Settings' },
  { id: 'gallery', label: 'Design' },
] as const
export type PageId = (typeof PAGES)[number]['id']
