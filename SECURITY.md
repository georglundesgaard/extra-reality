# Security

## What this covers

The code on `main`. The game is paused: nothing is hosted, and there are
no releases, so there are no supported versions beyond that. If you run
a server from this repository, you run `main`.

Things worth reporting:

- a way into another player's account or session, or around the admin
  surface's token;
- a way to give orders for a realm that is not yours, or to see what the
  rules keep private, such as a rival's planned path;
- a request that crashes the server or stops the tick;
- a way to make the project's agents act on text from an account they do
  not trust, or to make the workflows run something they should not.

The development defaults in `deploy/docker-compose.yml` (the session
secret, the database password) and the seeded test accounts are not a
finding: they are documented as development-only. A process started with
`ER_ENV=production` refuses to boot with the default session secret,
with seeded test accounts, or without secure cookies.

## How to report

Report privately through GitHub: on this repository's **Security** tab,
choose **Report a vulnerability**, or go straight to
<https://github.com/georglundesgaard/extra-reality/security/advisories/new>.

Please do not open a public issue with the details. Say what you found,
how to reproduce it and what you think it allows.

## What to expect

One person maintains this in spare time. There is no bounty and no
promised response time. A confirmed problem is fixed on `main` and
described in a published advisory, with credit to you if you want it.
