// A person's contact details (#1126): people.setDetail and people.removeDetail. Details are the
// owner's personal data: never in an event payload, a log, a daily line or a nudge. Logs hold ids
// and counts only. Contract stub: the details lane builds it.
import { ActionError, implement } from '@silas/sdk'
import { removeDetail, setDetail } from '../contract.ts'

export const setDetailAction = implement(setDetail, () => {
  throw new ActionError('not_built', 'people.setDetail is not built yet.', 500)
})

export const removeDetailAction = implement(removeDetail, () => {
  throw new ActionError('not_built', 'people.removeDetail is not built yet.', 500)
})
