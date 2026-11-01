// Shared action registry: used by the AI (tools), Telegram, tray and control panel.
import * as bot from './bot.mjs'
import * as sup from './supervisor.mjs'
const keys = Object.keys(bot.WIDGETS)
bot.AI_TOOLS.push(
  { def: { name: 'widget_visibility', description: 'Show, hide or toggle one desktop widget or all of them. Hidden widgets keep running.', parameters: { type: 'object', properties: { name: { type: 'string', enum: [...keys.filter(sup.hasIpc), 'all'] }, action: { type: 'string', enum: ['show', 'hide', 'toggle'] } }, required: ['name', 'action'] } }, run: a => sup.setVisible(a.name, a.action) },
  { def: { name: 'meal_today', description: "Read today's meal checklist from the Meal widget (what is checked / still to eat).", parameters: { type: 'object', properties: {} } }, run: async () => ({ ok: true, result: (await bot.hMeal()).text.replace(/<[^>]+>/g, '') }) },
  { def: { name: 'meal_check', description: 'Tick (check off) a meal/food item on the Meal widget for the current day.', parameters: { type: 'object', properties: { item: { type: 'string', description: 'Item name as shown on the widget' } }, required: ['item'] } }, run: async a => ({ ok: true, result: (await bot.mealCmd('check', a.item)).text }) },
  { def: { name: 'meal_edit_plan', description: 'Edit the weekly meal plan with a natural-language change (e.g. "put all the rice together"). Uses AI; counts toward the AI budget.', parameters: { type: 'object', properties: { change: { type: 'string' } }, required: ['change'] } }, run: async a => ({ ok: true, result: (await bot.mealCmd('edit', a.change)).text }) },
  { def: { name: 'meal_end_day', description: 'End the current meal day on the Meal widget and log it (advances to the next day).', parameters: { type: 'object', properties: {} } }, run: async () => ({ ok: true, result: (await bot.mealCmd('endday')).text }) },
  { def: { name: 'widget_power', description: 'Start or stop a widget process (stop keeps it off until started).', parameters: { type: 'object', properties: { name: { type: 'string', enum: keys }, action: { type: 'string', enum: ['start', 'stop'] } }, required: ['name', 'action'] } }, run: a => a.action === 'start' ? sup.start(a.name) : sup.stop(a.name) },
)
export const ACTIONS = Object.fromEntries(bot.AI_TOOLS.map(t => [t.def.name, t]))
export const describe = () => bot.AI_TOOLS.map(t => t.def)
export async function runAction(name, args = {}) { const t = ACTIONS[name]; if (!t) return { ok: false, error: 'unknown action' }; try { return await t.run(args, bot.cfg.chatId) } catch (e) { return { ok: false, error: e.message } } }