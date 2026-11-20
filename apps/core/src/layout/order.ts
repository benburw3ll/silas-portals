// The order portals fall in when the owner hasn't saved one (#294, #387): cluster (home, body,
// mind), then name. Pure. Widget windows' tidy, which also kept the last tidy's order, went with
// them (ADR-0039); this order stays for the portal order's fallback.
import { CLUSTER_ORDER, clusterOf, type Clusters } from './settings.ts'

/** Cluster (home, body, mind), then name; each widget once. */
export function defaultOrder(widgets: readonly string[], clusters: Clusters): string[] {
  const rank = (w: string) => CLUSTER_ORDER.indexOf(clusterOf(w, clusters))
  return [...new Set(widgets)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}
