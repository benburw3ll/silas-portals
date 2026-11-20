# todo

An ADHD-friendly to-do list: colour-coded areas, one task at a time on a timer, photos turned into tips and tasks, and patterns from what you did.

- **Actions:** `todo.status`, the current state, and `todo.add`, which adds one for today.
- **Events:** `todo.updated` (retained), sent when it changes, for the widget. Named events (ADR-0026), for other portals, automations and nudges:
  - `todo.added` (not retained), when one is added for today: `{ day, count, at }`, today's date, its new count and when.
- **Jobs:** `todo.refresh`, every 15 minutes, and `todo.remind`, each evening hour from 6 to 10 pm.
- **Alerts:** `todo.reminder`, an evening reminder with Snooze and Done. It starts off: the owner turns it on in the hub or with `cli alerts on todo.reminder`.
- **Telegram:** `/todo` shows the status.
- **Widget:** `ui/index.tsx`, in the panel family.
- **Data:** where it comes from. Its table: `todo_days`, one row per day with that day's count (sensitivity: `general`).
