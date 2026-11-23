// Gift ideas from a person's notes (#1125) and the evening job that works them out ahead of the
// birthday text (#1127). Only the notes' text ever reaches the model: never a name, a nickname, a
// circle, a birthday or a detail. Logs hold ids and counts, never a note or an idea.
// Contract stub: the gifts lane builds it.
import { ActionError, defineJob, implement } from '@silas/sdk'
import { giftIdeas } from '../contract.ts'

export const giftIdeasAction = implement(giftIdeas, () => {
  throw new ActionError('not_built', 'people.giftIdeas is not built yet.', 500)
})

/** Works out the ideas for the ahead people of the next birthday text, the evening before. */
export const birthdayGiftsJob = defineJob({
  name: 'people.birthdayGifts',
  description:
    'The evening before a birthday text, gift ideas for the people it names days ahead, from their notes.',
  schedule: '0 20 * * *',
  run: () => undefined,
})
