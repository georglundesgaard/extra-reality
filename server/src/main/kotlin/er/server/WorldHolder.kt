package er.server

import er.sim.WorldState

/**
 * The single in-RAM world, replaced atomically after each tick. Request handlers grab
 * [state] once per request (a plain field read of a `@Volatile` reference is safe to share
 * across threads without further synchronization — no reader ever sees a partially-updated
 * [WorldState]).
 */
class WorldHolder(@Volatile var state: WorldState)
