// Shared by the server and the widget (no Node, no server code): the steps that set Hue up
// (#206), as its status, its tools and its widget say them. The dashboard carries the bridge's
// failure as words only, so the widget tells "never set up" from "not answering" by these texts
// (#845). The secret's JSON keys are in the README.

export const SET_UP_STEP = 'Store the Hue bridge with `cli secrets set hue.bridge`.'
export const UNREADABLE_STEP =
  "Store the Hue bridge again with `cli secrets set hue.bridge`: the stored settings can't be read."
export const BAD_ADDRESS_STEP =
  "Store the Hue bridge again with `cli secrets set hue.bridge`: the stored address isn't valid."

const STEPS: readonly string[] = [SET_UP_STEP, UNREADABLE_STEP, BAD_ADDRESS_STEP]

/** Whether a dashboard's `error` is one of the setup steps: the bridge needs setting up. */
export const isSetupStep = (error: string | null | undefined): boolean =>
  error != null && STEPS.includes(error)
