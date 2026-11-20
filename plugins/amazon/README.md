# amazon

Your Amazon orders, and a cart built from what you usually buy.

- **Actions:** `amazon.status`, the current state, and `amazon.add`, which adds one for today.
- **Events:** `amazon.updated` (retained), sent when it changes, for the widget. Named events (ADR-0026), for other portals, automations and nudges:
  - `amazon.added` (not retained), when one is added for today: `{ day, count, at }`, today's date, its new count and when.
- **Jobs:** `amazon.refresh`, every 15 minutes.
- **Telegram:** `/amazon` shows the status.
- **Widget:** `ui/index.tsx`, in the panel family.
- **Data:** where it comes from. Its table: `amazon_days`, one row per day with that day's count (sensitivity: `general`).
