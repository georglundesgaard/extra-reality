# Living World — Stewards, AI Rulers, Letters and Notifications (Epic 15)

**Date:** 2026-12-26
**Status:** design, approved by Georg 2026-12-26
**Belongs to:** the isometric rewrite master plan
(`docs/superpowers/plans/2026-12-26-isometric-rewrite.md`). This document
sits at the same altitude as that plan: it fixes decisions and
boundaries, and lists what each phase's own spec must settle. It is not
an implementation plan.

## 1. Intent

The world should live on its own. It is one long campaign with no end,
filled with many different AI players. People come and go. A player sets
goals for their realm, the realm keeps working towards them while the
player is away, and word of important events reaches the player by
e-mail, in the desktop client, or on their phone. How often to visit is
then the player's choice, not the game's demand.

Today none of this exists. The code has no AI of any kind, a realm
without a player stands still, an account is a username and a password,
and the only notification is a web push when attacked.

## 2. Goals, non-goals, anti-goals

**Goals**

- A world that is worth looking at when no human has logged in for a
  week.
- Neighbours that differ from each other and are recognisable over
  weeks: what they want, how they go about it, how they write.
- Being away is safe. A realm is looked after, and can be taken back.
- The player decides how much attention the game gets.
- The tick stays deterministic and testable without a network: the
  same world, orders and stored directives give the same result.
- Spending on the Claude API is bounded by a number an admin sets.

**Non-goals**

- Binding treaties or alliances in the rules (Epic 3 keeps those).
- AI that plays as well as possible. Distinct and plausible beats
  optimal.
- SMS, and a phone client. Both may come later.
- Real-time conversation with a ruler. Letters are slow, like the game.

**Anti-goals** — it has failed if any of these is true, even if it works

- A tick waits for, or fails because of, an external API.
- An AI realm gets bonuses a human realm does not. AI rulers play by the
  same rules through the same steward.
- A letter can talk a ruler into something the rules would not let a
  ruler do.
- Spend can exceed the cap.
- Notifications nag until players switch them off.
- An e-mail address or other personal data ends up in a log, a fixture,
  a prompt, or this public repository.

## 3. Decisions

### Georg's rulings (2026-12-26)

Numbered on from the master plan's D1–D11.

| # | Ruling |
|---|---|
| D12 | The world is filled with many distinct AI players. Each has a **goal** and a **strategy**. The thinking may be done by calls to the Claude API. |
| D13 | Defence comes first. Every realm keeps three **standing duties**: a sufficient defence, armies that are supplied, and armies that are strengthened when needed. |
| D14 | **Armies have supplies they can run out of.** An army cut off from its own land weakens; supply lines can be attacked and must be protected. This is a new rule in the sim, specified in Phase 1b together with unit types. |
| D15 | Rulers can write **letters** to players and to each other. Letters have no effect in the rules; a broken promise is visible in the story, not punished by the sim. |
| D16 | A realm whose player stops coming gets a **Claude regent**, and the player gets the realm back on return. A new player chooses between founding a new realm and **inheriting a random AI realm**. |
| D17 | **Web push is dropped.** The first version notifies by e-mail, in the desktop client with an OS notification, and by push to phones — ntfy is the candidate for the first version. SMS can be added later if needed. |
| D18 | The number of AI rulers is set in the admin GUI: **20 by default, up to 100**. Spend on the Claude API has a **monthly cap, 80 USD by default**, and the game notifies the admin when spend approaches it. |
| D19 | Built as **two layers with single calls** (section 4, approach 1). |
| D20 | New players come in through a **private invitation link**. Whoever has the link can use it to create an account, any number of times. The admin is notified every time an account is created. |
| D21 | **The steward is on by default** for a human realm too. A new realm starts with the goal *Hold*, so the standing duties are kept from the first tick. The player can switch the steward off, or exempt single armies. |
| D22 | **A regency ends after 90 days** (adjustable). The realm then becomes an ordinary AI realm that others can inherit, and the player starts as a new player if they return. A player can also **abdicate**, with the same effect. |
| D23 | The rulers **start on Claude Opus 5.6**, with the default of 20 realms, and the model is adjusted later if needed. It stays a per-world setting. |

Georg also approved the following as proposed:

- The steward is the same for every realm, human or AI.
- A goal is one of a few fixed choices; a strategy is a few settings.
- Each AI ruler gets a personality once, and keeps a chronicle.
- Claude is called seldom: daily, on major events, and on letters.
- A player steers their own realm with the same goals and settings, and
  orders given by hand override the steward.

### Calls made in this document

Mine, not Georg's; each is open to correction.

- The steward lives in `sim` as a pure function and is built in its own
  phase after unit types (section 5.1, section 10).
- The Kotlin pathfinder and threat assessment move forward from Phase 2
  into that phase, because the steward cannot issue a move without them.
- Hex ownership widens from one byte to two in Phase 1b's snapshot bump
  (section 8).
- Letters from one AI ruler to another are answered only at the daily
  revision, and a player's letters are limited per day (section 6.4).
- Every failure of a ruler call means "keep the last stored directive"
  (section 6.5).
- Letters may be sent between any two realms, human or AI. A human's
  letters belong to the account and are never inherited (section 6.6).
- `/api/v1` may grow by additions after Phase 2; only a breaking change
  needs a new version (section 10).
- "Reproducible" means a single tick in a test, not replaying a
  campaign (section 6.2).
- Absence before a regent takes over: 7 days by default, configurable.
- The admin can replace the invitation link, which ends the old one.
- The choice between founding and inheriting is made at first login.
- A regent does not count towards the number of AI rulers (D18) but its
  calls count against the cap. It writes letters in its own name, as
  regent for the realm, never in the player's.
- If the player had switched the steward off, the regent switches it on.
- The admin is warned at 75 % of the cap.

### Open, by design

- **Whether the model or the number of rulers changes later (D23).**
  The measurement task in section 7 gives the real token counts to
  decide that on.

## 4. Approaches

Three ways of giving a realm a mind were weighed.

1. **Two layers, single calls — chosen (D19).** A *steward* in ordinary
   code turns a goal and a strategy into orders every tick. A *ruler* is
   one Claude call per revision: the realm's situation goes in, a goal, a
   strategy and any letters come out in a fixed schema. What the ruler
   decides is stored as data. The tick never touches the network, any
   tick can be reproduced in a test, and when Claude is unreachable or
   the cap is spent the realms carry on.
2. **Claude gives the orders itself, every tick.** Freer behaviour in
   theory. The tick would depend on the API answering, could not be
   replayed or tested offline, and at eight ticks a day costs roughly
   eight times as much before any tool loop — beyond the cap at the
   default of 20 rulers.
3. **Managed Agents, one persistent agent per ruler.** Anthropic hosts
   the loop and the agent's memory, which suits a ruler that remembers.
   It is in beta and bills session runtime on top of tokens. Each
   revision here is one question with one answer, so there is no agent
   loop to host; and a chronicle in the game's own database is a memory
   the game controls, can show the player, and can hand to an heir.

## 5. The steward

### 5.1 What it is

A pure function in `sim`:

    steward(world, empireId, directive, tuning) -> List<Order>

Deterministic: the same inputs give the same orders. Any randomness is
derived from the world tick and the empire id. It has no I/O and is
tested with scripted wars, as the sim's passes are.

The backend runs it at tick time, before the pipeline, for every realm
whose steward is on. It is on by default (D21): a new realm, human or
AI, starts with the directive *Hold*, which is the standing duties and
nothing more. A player can switch the steward off for the whole realm
or exempt single armies from it. An army or garrison the player has
given an order this tick is left alone by the steward for that tick.

### 5.2 Standing duties (D13)

Before anything a goal asks for, the steward does three things, in this
order of priority:

1. **Defence.** Hold enough force, garrisons first, where a neighbour's
   forces could reach the capital, cities and supply anchors.
   "Sufficient" is measured against a threat assessment of nearby
   foreign forces.
2. **Supply.** Keep armies within supply and the lines to them covered
   (the rule itself is D14, Phase 1b). Never recruit beyond what the
   treasury can keep paid.
3. **Strength.** Reinforce armies that have fallen below what their task
   needs.

A goal only spends what is left after the duties.

### 5.3 Directive: goal and strategy

A **directive** is a goal plus a strategy. It is the only thing a ruler
or a player hands the steward.

| Goal | Meaning |
|---|---|
| Hold | Keep what the realm has. |
| Grow | Expand into unclaimed land. |
| Take | Capture a named city or region. |
| War | Fight a named realm. |
| Build up | Gather strength and treasury. |

The **strategy** is a few settings: how much risk to take, the split
between garrisons and field armies, and which front comes first.

### 5.4 What the steward needs that does not exist

- **A pathfinder in Kotlin.** The sim has none; the only one is in the
  web client. The master plan had it in Phase 2 as a reference for the
  golden fixtures. It is built here first, in `sim`, and Phase 2 reuses
  it.
- **Threat assessment in Kotlin.** Today it exists only as the client's
  route-danger marks. The steward's "sufficient defence" needs the same
  judgement on the backend.

### 5.5 A side benefit

Stewards can play each other. The master plan's risk 8 is that unit
types and supply change combat with nobody to playtest; steward against
steward over a few hundred ticks is a balance signal that needs neither
players nor a client.

## 6. Rulers

### 6.1 What a ruler is

A ruler belongs to one realm and has:

- a **persona**, written once when the ruler is created: a name, a
  temperament and a long-term ambition;
- a **chronicle**: short entries on what each neighbour has done to it
  and what it has done back, added to at every revision;
- the realm's current **directive**.

Differences between AI realms come from persona, chronicle and where
the realm lies. The steward is identical for all of them.

### 6.2 The interface

    interface Ruler { fun revise(situation: Situation): Revision }

- `Situation` is built by backend code: the realm's own numbers, its
  neighbours with relative strength, progress on the current goal,
  recent events, the chronicle, and unread letters. It is a summary with
  a fixed size budget, never a dump of the map, so that the cost of a
  call is predictable.
- `Revision` is a directive, zero or more letters, and one chronicle
  entry.
- Two implementations: `ScriptedRuler` (canned personas and simple
  rules; used in tests, in local development and wherever no API key is
  configured) and `ClaudeRuler`.

Every revision is stored with the tick it took effect at. The steward
reads the latest stored directive, so a tick is reproducible from the
world, the orders and the directives in force. That is a property for
tests, not a promise to replay a campaign: only the last 200 ticks are
kept, and realms are founded and handed over between ticks, outside the
pipeline, as spawns are today. Replays remain Epic 2.

### 6.3 The Claude call

- The backend is Kotlin and uses the official Java SDK.
- One request per revision, with structured output in a fixed JSON
  schema. The stop reason is checked before the result is used.
- The persona and the instructions are the stable prefix of the prompt
  and are cached; the situation follows.
- Named targets in a revision must exist in the world. A revision that
  names something that does not exist is discarded.
- The API key is a backend secret from the environment. It never enters
  the repository, and local development runs `ScriptedRuler`.

### 6.4 When a ruler thinks

| Trigger | How | Limit |
|---|---|---|
| Daily revision | Message Batches API (half price); applied at the first tick after the result arrives | Once per ruler per day |
| Major event: capital threatened, a neighbour eliminated, the goal reached or out of reach | Direct call | A small number per ruler per day |
| Letter from a human player | Direct call for the reply | A small number per ruler per day; further letters wait for the daily revision |
| Letter from another AI ruler | Waits for the daily revision | — |

The last row prevents two rulers from answering each other in a loop
until the budget is gone.

The limits above are per ruler. There is also a limit **per sender**: a
player may send a small number of letters a day, and only some of those
trigger a direct reply; the rest wait for the daily revision. Without
it, one player writing to every ruler could spend the month's cap in a
day and stop every ruler in the world.

Batches usually finish within an hour but may take up to 24 hours and
can expire; an expired request is not billed and is simply retried in
the next day's batch.

### 6.5 Failure

The server-side fallback parameter is not available in batches, so no
fallback model is assumed anywhere. Every outcome other than a valid
revision — a refusal, a schema failure, an expired or errored batch
request, an unreachable API, a spent cap — has the same result: the
last stored directive stays in force and the steward keeps working.

### 6.6 Letters

- Plain text, with a length limit. From any realm to any realm.
- Delivered to the recipient's inbox in the client; a letter is one of
  the notification events of section 9.
- **A letter is data, never an instruction.** In the prompt it is
  quoted material from a named sender. The ruler's output is only the
  fixed schema, and the only thing in that schema that affects the world
  is a directive, which the steward carries out within the rules. A
  persuasive letter can change a ruler's mind — that is diplomacy — but
  cannot make it hand over land or treasury, because no such action
  exists.
- An admin can read all letters, for moderation.
- Letters and realm names are sent to Anthropic as part of a ruler's
  prompt; e-mail addresses and other account data never are. A realm's
  name is public in the game already, but today a respawn falls back to
  the account's username as the realm name, so the two can be the same
  string. Phase 2b either ends that fallback or tells the player that a
  realm name is public and leaves the game. The homepage's privacy note
  says all of this in plain words.
- **A human's letters belong to the account, not the realm.** They are
  never handed to an heir or shown to another player. What an heir
  receives is the AI ruler's own correspondence and chronicle.

## 7. Cost

**All figures here are unmeasured estimates.** They assume about 6,000
input and 1,500 output tokens per revision, at the list prices of
December 2026. Thinking cannot be switched off on the current Opus and
is billed as output, so the output figure is probably low.

Daily revision through the Batches API, per month:

| AI rulers | Claude Opus 5.6 | Claude Haiku 5.5 |
|---|---|---|
| 20 (default) | about 16 USD | under 1 USD |
| 50 | about 40 USD | about 1 USD |
| 100 (maximum) | about 80 USD | about 2 USD |

Letters and major events come on top, at full price. At the maximum of
100 rulers the daily revisions alone would use the whole default cap on
Opus 5.6.

**The spend meter**

- The backend adds up the cost of every call from the token usage in
  the response and a price table in configuration (prices change; the
  table is not code).
- Before a batch is submitted its cost is estimated; a batch that would
  pass the cap is not sent.
- **Monthly cap: 80 USD by default**, set in the admin GUI. It resets at
  the start of each calendar month (UTC).
- At 75 % the admin is notified; at 100 % again, and rulers stop
  thinking until the month turns or the cap is raised.
- The meter is the game's own count, not Anthropic's invoice. The cap
  should sit below what the admin is actually prepared to pay.

**Measurement, early.** The rulers start on Claude Opus 5.6 (D23). An
early task of the rulers phase runs a fixed set of canned situations
through that model and one cheaper candidate at explicit effort
settings, and records tokens, cost and the output itself. The measured
numbers replace the estimates above, and are what Georg adjusts the
model or the number of rulers on.

Claude Opus 5.6 requires that the organisation allows 30-day data
retention, and batch results are kept for 29 days.

## 8. The world over time

- **AI population.** The admin sets the number of AI rulers (D18). When
  an AI realm is eliminated, a new one is founded in unclaimed land with
  a new persona. Raising the number founds realms gradually; lowering it
  removes nobody — fallen realms are just not replaced until the count
  is back under the setting.
- **Absence and the regent (D16, D22).** While a player is away the
  steward keeps following the player's directive. After the absence
  threshold a regent — an AI ruler — takes over, with the player's last
  goal as its ambition, and switches the steward on if it was off. When
  the player logs in again, control returns at once and the regent's
  chronicle stays as the record of what happened. After 90 days of
  regency the realm becomes an ordinary AI realm: the regent becomes
  its ruler, the realm counts towards the AI population, and the
  player's claim ends.
- **Abdication (D22).** A player can give up a living realm. It becomes
  an ordinary AI realm at once. (Abdication lands in Phase 2 and rulers
  in Phase 2b; in between, an abdicated realm is kept by its steward
  alone.) This is new: today a realm can only be
  left by being eliminated.
- **Arriving (D16, D20).** An account is created through the private
  invitation link; today only an admin can create one, and the realm is
  made in the same step. At first login the new player chooses between
  founding a realm in unclaimed land and inheriting a random AI realm.
  A realm held by a regent cannot be inherited — it still belongs to
  its absent player. The heir receives the AI ruler's chronicle and
  correspondence (section 6.6). A player whose regency ran out, or who
  abdicated, arrives the same way as a new player.
- **Empire ids.** Hex ownership is one byte per hex and almost every
  pass reads it as a signed value, so the real limit is **127 realms
  over a world's whole life** — ids are never reused and every respawn
  mints a new one. A campaign without end with up to 100 AI realms and
  their replacements passes that within weeks. Ownership widens to two
  bytes per hex in Phase 1b. That is more than a codec change: every
  pass that compares an owner is touched, which is why it rides with the
  phase that already rewrites the army model and bumps the snapshot
  format, and lands before `/api/v1` fixes the chunk format.
- **Telling realms apart.** The palette has eight colours. A world of
  dozens of realms needs more than colour — banners or heraldry — which
  is a question for the client's rendering spec (Phases 3 and 5).

## 9. Notifications

### 9.1 Channels (D17)

One `Notifier` interface in the backend; a channel is an implementation.

| Channel | First version | Notes |
|---|---|---|
| E-mail | Yes | Also gives password reset, which does not exist today. |
| Desktop client + OS notification | Yes | Only while the client is running. Whether Godot can raise OS notifications on all three platforms is added to the Phase 1 spike's questions. |
| Push to phones | Yes, through ntfy | Until the game has a phone client of its own. |
| SMS | Later, if needed | Same interface. |

**Web push goes.** The VAPID keys, the push-subscription route, the
service worker and the web-push dependency are not carried into
`/api/v1`; they leave with the frozen web client.

### 9.2 ntfy

ntfy has apps for Android and iOS. Each player gets a long random topic,
shown in the client as a link and a QR code to subscribe to. Known
limits, accepted for a first version:

- On the public ntfy server an unguessable topic name is the only
  protection, so notification text carries nothing sensitive.
- The iOS app is, by its makers' own description, basic and somewhat
  buggy.
- Self-hosting would not remove the dependency on the public server for
  iOS, so the public server is used.

Because it sits behind `Notifier`, it can be replaced by push from the
game's own phone client without the rest of the backend noticing.

### 9.3 What is worth a notification

- The capital is threatened.
- An army is cut off from supply.
- A city is lost or taken.
- A letter has arrived.
- The goal is reached, or can no longer be reached.
- A regent has taken over the realm.

Plus a **digest** by e-mail, daily or weekly as the player chooses: the
steward's report on what it did while the player was away. Each player
chooses which events go to which channel. Admin notices — the spend
warnings of section 7 and every new account (D20) — go through the same
`Notifier`.

### 9.4 Accounts and personal data

An account gains an e-mail address, an ntfy topic, notification
preferences and a digest frequency. Sign-up (Phase 2) asks only for a
username and a password; the address is added and verified in Phase 2c,
and is needed for e-mail notifications and password reset, not to play. E-mail addresses are personal data:

- the backend can delete them on request, with the account or alone;
- they are never logged, never put in a prompt, never in fixtures or
  seeded test data, and never in this repository;
- local development sends mail to a mail catcher in the compose stack.

Real delivery needs a hosted backend and a mail sender, so it works
from Phase 8; everything before that is verified locally (D7 holds).

## 10. Where it lands in the master plan

| Phase | Change |
|---|---|
| 1 (spike) | One more question: OS notifications from Godot on Windows, Linux and macOS. |
| 1b (unit types) | Gains the **supply rule** (D14) and the **two-byte owner**. |
| **1c — Steward** (new; after 1b) | Kotlin pathfinder, threat assessment, directives, the steward, steward-against-steward scripted wars. The pathfinder is its first task, so that Phase 2 can start on it. |
| 2 (backend API) | Sign-up through the invitation link, with the found-or-inherit choice and abdication (D20, D22; inheriting needs 2b before it has anything to offer). `/api/v1` carries directives, in the shape Phase 1c's spec fixes — that spec is therefore written before Phase 2's. Reuses the pathfinder from 1c. `/api/v1` is additive from here on: later phases add routes, and only a breaking change needs `/api/v2`. |
| **2b — Rulers and the living world** (new; after 1c and 2) | `Ruler`, `ScriptedRuler`, `ClaudeRuler`, the spend meter, the measurement task, letters, chronicle, AI population, regent, inheritance; adds the letters and chronicle routes to `/api/v1`. |
| **2c — Notifications** (new; side lane after 2) | `Notifier`, e-mail on accounts with verification and password reset, ntfy, the digest; adds the notification-preference routes to `/api/v1`. |
| 4 (gameplay) | Grows beyond parity: a goal and strategy panel, the letters inbox, the chronicle, notification settings, in-client and OS notifications. |
| 6 (admin GUI) | The invitation link: show, replace. Number of rulers, model, cap and spend meter, a pause switch for all rulers, the ruler list with persona and last revision, letter moderation. |
| 8 (cutover) | Also needs 2b and 2c. Hosting now includes a mail sender and the Claude API key. |

Other edits to the master plan once this design is approved:

- **Decisions:** add D12–D23; rewrite D6 (web push goes); note on D5
  that phones get notifications before they get a client; note on D7
  that the Claude API and a mail sender are running costs from Phase 8.
- **Epics:** add Epic 15; mark Epic 3 (Diplomacy tools) as partly picked
  up — letters now, pacts still future.
- **Risks:** add "a language model in the loop" (cost, refusals,
  letters as an injection surface, output nobody can unit-test) and
  "three new rule systems before any player" (unit types, supply,
  stewards).
- **Founding-spec amendments:** the scale line (5–20 empires,
  invite-only — still by invitation, now by link, in a world of many AI
  realms), "no diplomacy mechanics", "username + password, no
  registration or e-mail flows", and the out-of-scope list.

## 11. Left to the phase specs

**Phase 1b** — where supply comes from and how it reaches an army; how
fast a cut-off army weakens; whether supplies can be captured.

**Phase 1c** — the exact fields of a directive; how "sufficient
defence" is computed; how the steward and hand-given orders interleave
beyond the per-tick rule in 5.1; how the steward picks routes and
targets for each goal; what the scripted wars must show.

**Phase 2** — the sign-up flow behind the invitation link and what
guards it (rate limits on account creation); how abdication is
confirmed.

**Phase 2b** — the situation summary's contents and size budget; the
revision schema; persona generation; chronicle length and pruning; the
per-ruler and per-sender limits in 6.4; letter length; how a regent's ambition is derived
from a player's goal; how fast new AI realms are founded.

**Phase 2c** — the mail sender; verification and reset flows; the
wording of each notification; the digest's contents; rate limits per
player per channel.
