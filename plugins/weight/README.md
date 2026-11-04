# weight

Daily weigh-ins: current weight and its changes, the daily trend with a 7-day average, weekly averages and a logging streak.

- **Actions:** `weight.status`, the current state.
- **Events:** `weight.updated` (retained), sent when it changes.
- **Jobs:** `weight.refresh`, every 15 minutes.
- **Widget:** `ui/index.tsx`, in the panel family.
- **Data:** where it comes from, which tables it owns (`weight_*`), and, while v0.1 runs, what it reads from the v0.1 checkout and who owns that until the cutover.
