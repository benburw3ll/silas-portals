// The everyday words of a message to Silas (#1116): words, verbs of talking to an assistant or a
// computer, times and fillers that any message may hold. A one-word term from the owner's data
// that is one of these never names its portal: a product called "Paste" must not take a message
// like "give me what to paste" to the shop. Never a home's nouns (rooms, foods, places): those are
// how the owner names things, and a portal's own keywords keep them.
export const COMMON_WORDS: ReadonlySet<string> = new Set(
  [
    // Small words
    'a an the and or but nor so yet if then than that this these those there here',
    'i me my mine we us our you your yours he him his she her it its they them their',
    'is am are was were be been being do does did done have has had having will would',
    'can could shall should may might must not no yes yeah yep nope ok okay',
    'of in on at to for from by with without into onto off out up down over under about',
    'what which who whom whose when where why how all any some every each both either',
    'just also too very really quite still even only already again ever never always',
    'more most less least much many few lot lots bit little enough other another same',
    'please thanks thank hi hello hey sorry maybe sure fine good great nice well cool',
    // Talking to an assistant or a computer
    'ask tell say said show give gave send sent get got put take took make made let',
    'try tried check see look find found keep kept help need want like know think',
    'mean meant remember forget forgot start stop go going come came done finish',
    'copy paste type typed click tap press open close save saved edit change changed',
    'add added remove removed delete list read write wrote text message reply answer',
    'thing things stuff something anything nothing everything way time times part',
    'one two three four five first second third last next new old',
    // Times
    'now today tonight tomorrow yesterday later soon earlier before after once twice',
    'morning afternoon evening night day days week weeks month year moment minute',
  ]
    .join(' ')
    .split(' '),
)
