package er.sim

import er.sim.pass.ForceKind

/**
 * What happened this tick, as data.
 *
 * Deliberately language-free: no prose, no formatting, no serialization annotations. The sim
 * states facts; the server maps them to DTOs and the client composes them into sentences. Keeping
 * words out of here is what lets the story be rewritten — or translated — without touching the
 * simulation.
 */
sealed class ReportEvent {
    /**
     * One force's exchange this tick: what it lost, what it has left, who it was fighting, and
     * [hex] — where this force stood when it fought (after MovementPass, the hex BattlePass reads).
     *
     * [hex] is the force's OWN hex, not the fight's: contact reaches across battleContactRadius,
     * so one exchange can span several hexes, and each side's copy says where that side was —
     * the same fact [ForceDestroyed.hex] states for a force that dies. Added for issue #882: a
     * static siege's middle ticks carry no march and no death, so nothing else placed them.
     *
     * [lossByType] and [countsAfter] are [lossTaken] and [strengthAfter] per unit type, indexed by
     * the ids in [UnitTypes]. An army has both; a garrison has no types, and null for both.
     */
    data class BattleTick(
        val kind: ForceKind,
        val forceId: Int,
        val lossTaken: Int,
        val strengthAfter: Int,
        val opponents: List<Opponent>,
        val hex: Int,
        val lossByType: List<Int>? = null,
        val countsAfter: List<Int>? = null
    ) : ReportEvent() {
        data class Opponent(
            val empireId: Int,
            val kind: ForceKind,
            val forceId: Int,
            /** That opponent's total battle loss this tick, and its strength after. */
            val lossInflicted: Int,
            val strengthAfter: Int,
            /** The same two per unit type; null for a garrison. */
            val lossByType: List<Int>? = null,
            val countsAfter: List<Int>? = null
        )
    }

    /**
     * An army that actually advanced this tick: where it began and ended, how many STEPS it took
     * to get there, and how many waypoints it still has to walk.
     *
     * [hexesMoved] is steps along the route, not the distance between [fromHex] and [toHex] — the
     * two differ on any route that bends, and the client's march sentence puts this number beside
     * [hexesRemaining], which is counted the same way. Reported as a displacement they did not
     * add up to the route the player queued (issue #768).
     */
    data class ArmyMoved(
        val armyId: Int,
        val fromHex: Int,
        val toHex: Int,
        val hexesRemaining: Int,
        val hexesMoved: Int
    ) : ReportEvent()

    /**
     * A force lost to something other than battle. [cause] is `"bankruptcy"` (shrunk to nothing by
     * IncomePass and culled), `"starvation"` (an army cut off with no supplies, ended by
     * ArmySupplyPass) or `"disband"` (the player's own order).
     *
     * Battle dead are [ForceDestroyed] instead, and are removed by BattlePass before CapturePass
     * ever sees them — the two are different stories and must not be told with one type.
     */
    data class ForceLost(
        val kind: ForceKind,
        val forceId: Int,
        val hex: Int,
        val cause: String
    ) : ReportEvent()

    /**
     * An order that did what it said. [orderType] is the wire name, e.g. `"disband_army"`.
     *
     * The last three are for orders that change what an army is made of, and null for the others (a
     * move, a garrison). Lists are by unit type id, with every type present.
     */
    data class OrderApplied(
        val orderType: String,
        val strength: Int?,
        val hex: Int?,
        val forceId: Int?,
        /** [strength] by type: recruited, added, detached, joined in, disbanded. */
        val counts: List<Int>? = null,
        /** Army [forceId] after the order; null when it no longer exists. */
        val countsAfter: List<Int>? = null,
        /** Split: the new army. Merge: the army that ceased to exist. */
        val otherForceId: Int? = null
    ) : ReportEvent()

    /** An order that didn't. [reason] is the same string the existing note carries. */
    data class OrderRejected(val orderType: String, val reason: String) : ReportEvent()

    /** Net ground this tick, from the counters the passes were already keeping. */
    data class TerritoryDelta(val gained: Int, val lost: Int) : ReportEvent()

    /** Ground exchanged with one specific rival — who you took it from, and who took yours. */
    data class TerritoryExchange(
        val empireId: Int,
        val takenFromThem: Int,
        val lostToThem: Int
    ) : ReportEvent()

    /** The tick's books. [bankrupt] is true exactly when the shrink branch ran. */
    data class Economy(
        val income: Int,
        val upkeep: Int,
        val treasuryAfter: Int,
        val bankrupt: Boolean
    ) : ReportEvent()

    /** An empire out of the war. Reported to everyone still in it, and to the empire itself. */
    data class EmpireEliminated(val empireId: Int) : ReportEvent()

    /**
     * An empire that has just been placed on the map — a new player, or one starting again after
     * being eliminated (issue #774, playtest #771).
     *
     * Global news like [EmpireEliminated], by that event's own reasoning: a rival leaving the
     * board changes the board the reader is playing on, and a rival arriving on it changes the
     * same board. Told once, on the first tick after the placement.
     */
    data class EmpireCreated(val empireId: Int) : ReportEvent()

    /**
     * A city found (round-7 spec §2). Carries its own name and hex rather than only an id: the
     * event is the first time any client hears of this city, so a lookup against a list it has
     * not been sent yet would find nothing. Reported to EVERY living empire — the map is public,
     * and a discovery is the whole board's news.
     */
    data class CityDiscovered(
        val cityId: Int,
        val name: String,
        val hex: Int,
        val byEmpireId: Int
    ) : ReportEvent()

    /**
     * A discovered city changed hands (issue #693).
     *
     * Global news like [CityDiscovered], and for the same reason: a discovered city is on every
     * board, and the empire that LOST one is the player with no other way to find out — the
     * scoreboard's city count moved and nothing said why.
     *
     * A city has no owner of its own (see [City]); who holds it is `owner[city.hex]`. So both ends
     * are hex owners, and `0` is the honest value at either end: ground taken from nobody has no
     * previous holder, and ground that decays back to nobody has no conqueror.
     */
    data class CityCaptured(
        val cityId: Int,
        val name: String,
        val hex: Int,
        /** Who holds it now, or 0 when the ground reverted to nobody. */
        val toEmpireId: Int,
        /** Who held it when the tick began, or 0 when nobody did. */
        val fromEmpireId: Int
    ) : ReportEvent()

    /** A force reduced to nothing. Reported to its owner and to everyone who was fighting it. */
    data class ForceDestroyed(
        val empireId: Int,
        val kind: ForceKind,
        val forceId: Int,
        val hex: Int,
        val byEmpireIds: List<Int>
    ) : ReportEvent()

    // The three below, from ArmySupplyPass, go to the army's own realm only.

    /** An army went from connected to cut off this tick; [stock] is what it has left after the tick. */
    data class SupplyCut(val armyId: Int, val hex: Int, val stock: Int) : ReportEvent()

    /** An army went from cut off to connected this tick; [stock] is what it has after the tick's refill. */
    data class SupplyRestored(val armyId: Int, val hex: Int, val stock: Int) : ReportEvent()

    /**
     * An army cut off with nothing left lost [loss] units this tick. [lossByType] and [countsAfter]
     * are [loss] and [sizeAfter] per unit type, indexed by the ids in [UnitTypes].
     */
    data class Starving(
        val armyId: Int,
        val hex: Int,
        val loss: Int,
        val lossByType: List<Int>,
        val sizeAfter: Int,
        val countsAfter: List<Int>
    ) : ReportEvent()
}
