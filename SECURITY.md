# Security Policy

OpenCare stores the **health data of vulnerable people**: medical history, treatments,
vitals, emergency directives. Any vulnerability in OpenCare is a vulnerability in the
privacy of a cared-for person and their family. We treat every report with that level
of seriousness, and we ask reporters to handle findings with the same care.

## Supported Versions

OpenCare is actively maintained on the `main` branch and latest release tags.

- `main`: supported
- Latest release (`v*`): supported
- Older releases: best effort only

## Reporting a Vulnerability

If you discover a security vulnerability, please do not open a public issue, a public
pull request or a public discussion about it.

Report it privately through GitHub:
[Report a vulnerability](https://github.com/NexaFlowFrance/OpenCare/security/advisories/new)
(Security tab of the repository). This opens a draft security advisory that only you and
the maintainers can see. Please open one report per vulnerability: each one gets its
own advisory and, once confirmed, its own CVE.

Include:

- A clear description of the issue
- Steps to reproduce
- Impact assessment (in particular: can health data of a circle be read or altered
  by someone outside that circle?)
- Proposed mitigation (if available)

If you cannot use GitHub, email contact@nexaflow.fr instead.

## Fixing a Vulnerability

If you also have a fix, keep it private until the advisory is published:

- From the draft advisory, start a **temporary private fork** and push your fix there.
  It is visible only to the people on the advisory.
- Do not push the fix to a public fork or open a public pull request: a public fix
  discloses the vulnerability before users can update.
- GitHub Actions do not run in temporary private forks; the maintainers run the tests,
  the build and the Docker stack locally before the release.

## Disclosure Process

- We acknowledge new reports within 72 hours.
- We triage and assess severity. Anything exposing care-circle data across circle
  boundaries, through public token pages (emergency sheet, magic links, handover) or
  through the kiosk is treated as high severity by default.
- We work on a fix with the reporter, in private, and agree on a disclosure date.
- For each confirmed vulnerability we request a CVE through GitHub and credit the
  reporter in the advisory, unless they prefer to stay anonymous.
- On the disclosure date we publish, together: the patch release (Docker images and
  Windows installer), the security advisories with their CVE, and release notes that
  ask every self-hoster to update.

Published advisories are listed on the
[Security Advisories](https://github.com/NexaFlowFrance/OpenCare/security/advisories) page.

## Security Best Practices for Self-Hosting

You are hosting health data: a few minutes of hardening are worth it.

- Set a strong `JWT_SECRET` (minimum 32 characters; the server refuses placeholder values).
- Set a strong `POSTGRES_PASSWORD` (the server refuses to start in production without one).
- Restrict `CORS_ORIGINS` to trusted frontend domains.
- Use HTTPS for both app and API in production (also required for web push and the PWA).
- Set `REGISTRATION_ENABLED=false` once every member of the circle has an account.
- Configure SMTP as soon as more than one family shares the instance. Without it, a
  forgotten password is reset through a circle admin, who then holds a link that
  opens the whole account.
- Treat magic links (`/care/<token>`), the emergency sheet QR and handover links as
  secrets: share them only with the intended caregivers, set expirations, and revoke
  them when a caregiver stops intervening.
- Consider `INTEGRATIONS_BLOCK_PRIVATE_IPS=true` on hardened deployments where
  integrations never target your LAN.
- Keep Docker images and dependencies up to date.
- Do not expose PostgreSQL publicly unless required.
- Back up the database and your `.env` securely (backups contain health data too).
