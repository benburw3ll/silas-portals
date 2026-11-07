# Security policy

Silas Portals is a personal hub that runs on one always-on Windows machine and holds the owner's data and the tokens for outside accounts. A problem in it matters, so thank you for reporting one.

## How to report

**Never put the details of a vulnerability in anything public:** not in an issue, a pull request, a discussion, a commit or a comment. That includes a proof of concept, the affected file and a pull request that fixes it.

- **Use private vulnerability reporting:** on the repository's **Security** tab, choose **Report a vulnerability**. It opens a private advisory that only you and the maintainer can see.
- **If that button is missing,** open an issue whose title and body say only `Security report, please get in touch`, with no details at all: nothing about what it is, where it is or how bad it is. The maintainer answers in that issue by adding you to a private draft security advisory, where the details go.

GitHub is the only way in. There is no email address or other channel.

## What is in scope

- **Core** (`apps/core`): the headless core with its HTTP API, the assistant and the Telegram door.
- **The desktop shell** (`apps/desktop`): the tray, the windows and core's lifetime.
- **The plugins** (`plugins/`): each portal's actions, events, jobs and widgets.
- **The backup format**: the encrypted backups and the recovery key (`docs/backups.md`, `apps/core/src/backup/`).
- **The screens door** (`apps/ui`): the hub window and the widgets that core serves to a screen.

A published advisory in one of this repository's dependencies that you think is reachable here is a report too: send it the same way.

## What is out of scope

- **The owner's own machine and accounts:** the hub machine, its Windows account and the owner's accounts with outside services.
- **Third-party services** the portals connect to: report those to the service.
- **Social engineering** of the owner or anyone else.

## What to expect

- **There is no bounty,** paid or otherwise.
- **Every report gets an answer, not a deadline.** This is a one-person project, so a fix lands when it is ready; the answer says what happens next.
- The maintainer tracks a published advisory in a dependency with the security issue template (`.github/ISSUE_TEMPLATE/security.md`). That template is not for reporting a new vulnerability.
