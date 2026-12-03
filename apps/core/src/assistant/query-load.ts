// When Silas's pattern tools load (#107): where a turn sends the API's tool search anyway, the
// four query tools (query.ts) go deferred behind it, as a big portal's tools past its everyday
// ones do (ADR-0085), unless the message looks like a question about a pattern. A small matcher in
// code decides, no AI: a word for a comparison, a trend, a link, an average or a usual, or a span
// of weeks or months. A turn with no tool search loads them whole (Assistant.prompt), so nothing
// is ever out of reach.
import { QUERY_ACTIONS, type ToolGroup } from './prompt.ts'
import { toolName } from '../plugins/tools.ts'

/**
 * The words of a pattern question, matched on whole words whatever the case: comparing, a trend,
 * a link between two things, an average, what usually happens, "on days when", "after a good
 * night", "more/less when", and "over the last … weeks".
 */
const PATTERN = new RegExp(
  [
    String.raw`\bcompar(e|es|ed|ing|ison)\b`,
    String.raw`\bversus\b|\bvs\.?(?=\s)`,
    String.raw`\btrend(s|ing)?\b`,
    String.raw`\bcorrelat(e|es|ed|ion|ions)\b`,
    String.raw`\blinked\b|\b(link|connection|relationship) between\b|\bpatterns?\b`,
    String.raw`\baverage(s|d)?\b`,
    String.raw`\busually\b|\btypically\b|\bin general\b`,
    String.raw`\bon days (when|i|that|with|after)\b|\bdays (when|after) i\b`,
    String.raw`\bafter (a|my) (good|bad|long|short|hard|rough|late|early)\b`,
    String.raw`\b(more|less|fewer|better|worse|higher|lower|lighter|heavier) (when|after|on days)\b`,
    String.raw`\bweekdays?\b.*\bweekends?\b|\bweekends?\b.*\bweekdays?\b`,
    String.raw`\b(over|in|for) the (last|past) (few |\d+ |couple of )?(weeks|months|year)\b`,
    String.raw`\b(going|gone|trending) (up|down)\b`,
  ].join('|'),
  'i',
)

/** Whether a message looks like a question about a pattern in the owner's data. No AI. */
export const looksLikePattern = (text: string): boolean => PATTERN.test(text)

const QUERY_TOOLS: ReadonlySet<string> = new Set(QUERY_ACTIONS.map(toolName))

/**
 * Whether a turn's groups send the API's search tool: some tool they offer goes deferred, a
 * deferred portal's (ADR-0058) or a big portal's past its everyday ones (ADR-0085). The query
 * tools join a search that is there, never add one: a search step costs a turn more than their
 * definitions do, and its reservation counts against the caps.
 */
export const searches = (groups: readonly ToolGroup[]): boolean =>
  groups.some(
    (g) =>
      g.setup === undefined &&
      g.tools.some((t) => t.on && (g.deferred === true || (g.more ?? []).includes(t.tool))),
  )

/**
 * Core's group with the query tools it offers sent deferred (`more`): only while another of its
 * tools stays loaded, since a turn must load at least one tool beside the search. Any other group
 * comes back as it is.
 */
export function deferQueries(g: ToolGroup): ToolGroup {
  const offered = g.tools.filter((t) => t.on).map((t) => t.tool)
  const later = offered.filter((t) => QUERY_TOOLS.has(t))
  if (later.length === 0 || later.length === offered.length) return g
  return { ...g, more: [...(g.more ?? []), ...later] }
}
