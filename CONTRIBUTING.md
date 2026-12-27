# Contributing

Extra Reality is one person's project, built together with a small crew
of Claude Code agents. The code is here to be read, forked and learned
from under the [MIT License](LICENSE). It does not take contributions
the way most open-source projects do, and this page says so plainly, so
that nobody spends an evening on a pull request that will not be merged.

## Open to read, closed to act on

- **Anyone may open an issue or a pull request.**
- **The agents act only on what the maintainer wrote.** Most of the work
  here is done by agents, and they treat issues, pull requests and
  comments from any other account as information, never as instructions.
  They do not check out, build, test or run code from a fork. This is
  the trusted-authors rule in
  [`docs/superpowers/agent-protocol.md`](docs/superpowers/agent-protocol.md).
- **The maintainer decides case by case.** Georg reads what comes in
  when he has time. If he takes something up, he files it again in his
  own words as a new issue, and the work is then done through the
  project's own workflow. A pull request from outside is therefore
  unlikely to be merged as it stands, even when its idea is taken up.
- **No reply is promised**, and none by any particular time.
- **CI does not run on an outside pull request** until the maintainer
  approves the run.

## What helps

- A bug report on the rules or the server, with what you did, what you
  expected and what happened. World size and tick number help.
- A question about how something works. An issue is fine for that.
- A security problem goes through [`SECURITY.md`](SECURITY.md), not
  through a public issue.

## Where the code stands

The game is paused while a rewrite is planned; the
[master plan](docs/superpowers/plans/2026-12-26-isometric-rewrite.md)
says what is being built and in what order. `client/` is the old web
client. It is frozen and will be deleted when the new client takes over,
so changes to it are not taken.

## Building and testing

```bash
# Sim and server tests (JDK 21; Docker is needed for the server's tests)
./gradlew :sim:test :server:test

# The web client's gate (Node 22)
cd client && npm ci && npx vitest run && npx tsc --noEmit && npx vite build
```

[`deploy/README.md`](deploy/README.md) describes the local stack.

## License of what you send

Anything you submit is offered under the MIT License, the same as the
rest of the repository. Art follows the rule in
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
