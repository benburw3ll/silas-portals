# deals

Finds what you buy for less elsewhere: coupons, other stores and generic versions that hold up.

- **Actions:** `deals.status`, the current state, and `deals.add`, which adds one for today.
- **Events:** `deals.updated` (retained), sent when it changes, for the widget. Named events (ADR-0026), for other portals, automations and nudges:
  - `deals.added` (not retained), when one is added for today: `{ day, count, at }`, today's date, its new count and when.
- **Jobs:** `deals.refresh`, every 15 minutes.
- **Telegram:** `/deals` shows the status.
- **Widget:** `ui/index.tsx`, in the panel family.
- **Data:** where it comes from. Its table: `deals_days`, one row per day with that day's count (sensitivity: `general`).
