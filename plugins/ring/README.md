# ring

Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts.

- **Actions:** `ring.status`, the current state.
- **Events:** `ring.updated` (retained), sent when it changes.
- **Jobs:** `ring.refresh`, every 15 minutes.
- **Widget:** `ui/index.tsx`, in the glass family.
- **Data:** where it comes from, which tables it owns (`ring_*`), and, while v0.1 runs, what it reads from the v0.1 checkout and who owns that until the cutover.
