# github

Watches the owner's GitHub: runners online and pull requests by repository.

- **Actions:** `github.status`, the current state, and `github.add`, which adds one for today.
- **Events:** `github.updated` (retained), sent when it changes, for the widget. Named events (ADR-0026), for other portals, automations and nudges:
  - `github.added` (not retained), when one is added for today: `{ day, count, at }`, today's date, its new count and when.
- **Jobs:** `github.refresh`, every 15 minutes.
- **Widget:** `ui/index.tsx`, in the panel family.
- **Data:** where it comes from. Its table: `github_days`, one row per day with that day's count (sensitivity: `general`).
