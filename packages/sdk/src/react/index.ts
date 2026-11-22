// `@silas/sdk/react`: hooks for widget and hub UIs.
export {
  actionKey,
  useAction,
  useConnection,
  useEvent,
  useHost,
  useLatest,
  useOwner,
  useQuery,
  type UseActionOptions,
  type UseQueryOptions,
} from './hooks.ts'
export { CoreProvider, createQueryClient, useCore, type CoreProviderProps } from './provider.tsx'
export {
  BROWSER_LINK_KEY,
  BROWSER_LINK_POLL_MS,
  useBrowserLink,
  type BrowserLinkActs,
} from './browser-link.ts'
