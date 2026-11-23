# people

The people the owner knows, their birthdays and notes.

- **Actions:** `people.status`, the current state, and `people.add`, which adds one for today.
- **Events:** `people.updated` (retained), sent when it changes, for the widget. Named events (ADR-0026), for other portals, automations and nudges:
  - `people.added` (not retained), when one is added for today: `{ day, count, at }`, today's date, its new count and when.
- **Jobs:** `people.refresh`, every 15 minutes.
- **Telegram:** `/people` shows the status.
- **Widget:** `ui/index.tsx`, in the panel family.
- **Data:** where it comes from. Its table: `people_days`, one row per day with that day's count (sensitivity: `general`).
