---
name: Security advisory
about: Track a published advisory in a dependency. Not for reporting a new vulnerability here; see SECURITY.md.
labels: [security]
---

<!-- Issues are public: no names, health, money, habits, machines, accounts, chat ids or secrets. Trim personal values out of logs. -->

<!-- Only for an advisory that is already public. A new vulnerability in this repository, or how to exploit an advisory here, never goes in an issue: follow SECURITY.md. -->

**Advisory**
The advisory's id or link (GHSA, CVE or RUSTSEC).

**Severity**
low / medium / high / critical

**Affected package and version**
The package, the versions the advisory names, and the version this repository has.

**Reachable here?**
"Not reachable" and why, or which part uses the affected code (core, shell, UI, plugin `<id>`) once the fix has merged. While a reachable one is unfixed, write only "reachable, tracked privately", and keep which part and why in a private draft security advisory.

**Fix path**
A bump, a patch, or a waiver with an end date. For a reachable one, the reason it is safe until then goes in the draft advisory, not here.

**Needs Benny**
Any repository setting that must change, which only the owner can do. "None" when there is none.

Add this issue to the Silas Portals Project with Area, Version and Agent set (AGENTS.md, Picking work).
