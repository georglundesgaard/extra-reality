package er.sim.pass

import er.sim.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BattlePassTest {
    /**
     * A 20x20 all-plains world with two empires and nothing owned. Tests paint only the hexes
     * they care about, so an unpainted hex is neutral (owner 0) and counts for nobody — which is
     * itself one of the rules under test.
     */
    private fun world(): WorldState {
        val s = WorldState.empty(20, 20, 7L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", 0, 100)
        s.empires += Empire(2, "B", 399, 100)
        return s
    }

    private fun own(s: WorldState, x: Int, y: Int, empireId: Int) {
        s.owner[Hexes.id(x, y, s.width)] = empireId
    }

    /** The 7-hex disc around (x, y): the hex itself plus its real neighbours. */
    private fun disc(s: WorldState, x: Int, y: Int): List<Int> {
        val buf = IntArray(6)
        val id = Hexes.id(x, y, s.width)
        val n = Hexes.neighbors(id, s.width, s.height, buf)
        return listOf(id) + (0 until n).map { buf[it] }
    }

    // --- trespassing ---------------------------------------------------------------------

    @Test fun `border patrol on its own side is not trespassing`() {
        // 5 own / 2 enemy: standing near a border is not an incursion.
        val s = world()
        val d = disc(s, 10, 10)
        d.take(5).forEach { s.owner[it] = 1 }
        d.drop(5).forEach { s.owner[it] = 2 }
        assertEquals(7, d.size, "interior hex should have a full 7-hex disc")

        assertFalse(BattlePass.trespassing(s, Hexes.id(10, 10, s.width), own = 1, x = 2))
    }

    @Test fun `a force dragged into a pocket of enemy land is trespassing`() {
        // 1 own (the hex under its feet) / 6 enemy.
        val s = world()
        val d = disc(s, 10, 10)
        d.forEach { s.owner[it] = 2 }
        s.owner[Hexes.id(10, 10, s.width)] = 1

        assertTrue(BattlePass.trespassing(s, Hexes.id(10, 10, s.width), own = 1, x = 2))
    }

    @Test fun `an exact tie is not trespassing`() {
        // Strictly more, not at least as many: a 3/3 split leaves nobody the intruder.
        val s = world()
        val d = disc(s, 10, 10)
        d.take(3).forEach { s.owner[it] = 1 }
        d.drop(3).take(3).forEach { s.owner[it] = 2 }
        // the 7th hex is left neutral

        assertFalse(BattlePass.trespassing(s, Hexes.id(10, 10, s.width), own = 1, x = 2))
    }

    @Test fun `neutral hexes count for nobody`() {
        // 1 own / 2 enemy / 4 neutral: 2 > 1, so the enemy holds the disc despite owning under
        // a third of it. Neutral ground is not a tiebreaker for whoever is standing on it.
        val s = world()
        val d = disc(s, 10, 10)
        s.owner[Hexes.id(10, 10, s.width)] = 1
        d.filter { it != Hexes.id(10, 10, s.width) }.take(2).forEach { s.owner[it] = 2 }

        assertTrue(BattlePass.trespassing(s, Hexes.id(10, 10, s.width), own = 1, x = 2))
    }

    // --- engagement ----------------------------------------------------------------------

    /** An army for [empireId] at (x, y), with a distinct id per call. */
    private fun army(s: WorldState, id: Int, empireId: Int, x: Int, y: Int): Combatant {
        s.armies += Army(id, empireId, Hexes.id(x, y, s.width), 100)
        return Combatant(ForceKind.ARMY, id, empireId, Hexes.id(x, y, s.width), 100)
    }

    /** Paints every hex of the disc around (x, y) as [empireId]'s. */
    private fun ownDisc(s: WorldState, x: Int, y: Int, empireId: Int) {
        disc(s, x, y).forEach { s.owner[it] = empireId }
    }

    @Test fun `two armies facing each other across their own borders are not engaged`() {
        // Both stand on ground they clearly hold. A shared frontier is not a battle, or every
        // border would be permanently on fire.
        val s = world()
        ownDisc(s, 9, 10, 1)
        ownDisc(s, 11, 10, 2)
        val a = army(s, 1, 1, 9, 10)
        val b = army(s, 2, 2, 11, 10)
        val t = Tuning()

        assertFalse(BattlePass.engaged(s, t, a, b))
        assertFalse(BattlePass.engaged(s, t, b, a))
    }

    @Test fun `a force in a dragged pocket engages, and engagement is symmetric`() {
        // A's army sits in a pocket of B's land; B's army is two hexes away on its own ground.
        // Only one side is trespassing, and that is enough — the defender fights back.
        val s = world()
        ownDisc(s, 9, 10, 2)
        s.owner[Hexes.id(9, 10, s.width)] = 1
        ownDisc(s, 11, 10, 2)
        val a = army(s, 1, 1, 9, 10)
        val b = army(s, 2, 2, 11, 10)
        val t = Tuning()

        assertTrue(BattlePass.engaged(s, t, a, b))
        assertEquals(
            BattlePass.engaged(s, t, a, b),
            BattlePass.engaged(s, t, b, a),
            "engagement must not depend on argument order"
        )
    }

    /**
     * Two rivals on a THIRD empire's land never fought (issue #957, playtest #956): trespass asks
     * whether one force stands on the OTHER's ground, and on C's land both counts are zero. Georg's
     * ruling: rivals in contact range fight unless BOTH stand at home — at least as much of their
     * own disc as the rival's, and at least one hex of it.
     */
    @Test fun `two rival armies on a third empire's land engage (issue 957)`() {
        val s = world()
        ownDisc(s, 9, 10, 3)
        ownDisc(s, 11, 10, 3)
        val a = army(s, 1, 1, 9, 10)
        val b = army(s, 2, 2, 11, 10)
        val t = Tuning()
        assertFalse(BattlePass.trespassing(s, a.hex, own = 1, x = 2), "the old gate: neither is on the other's ground")
        assertFalse(BattlePass.trespassing(s, b.hex, own = 2, x = 1))

        assertTrue(BattlePass.engaged(s, t, a, b))
        assertTrue(BattlePass.engaged(s, t, b, a))
    }

    @Test fun `a rival on neutral ground engages a rival at home within range (issue 957)`() {
        // Accepted in the ruling: standing on ground you do not hold, within 3 of a rival, fights —
        // even when the rival stands at home.
        val s = world()
        ownDisc(s, 11, 10, 2)
        val a = army(s, 1, 1, 8, 10) // neutral: the world starts unowned
        val b = army(s, 2, 2, 11, 10)
        val t = Tuning()
        assertTrue(Hexes.distance(a.hex, b.hex, s.width) <= t.battleContactRadius)

        assertTrue(BattlePass.engaged(s, t, a, b))
        assertTrue(BattlePass.engaged(s, t, b, a))
    }

    @Test fun `two rivals at home on an even split do not engage (issue 957)`() {
        // The quiet border case at its tightest: each owns exactly as much of its disc as the
        // rival does, so `>=` keeps both at home.
        // Discs that do not overlap, each split 3 own / 3 rival / 1 neutral.
        val s = world()
        disc(s, 8, 10).let { d -> d.take(3).forEach { s.owner[it] = 1 }; d.drop(3).take(3).forEach { s.owner[it] = 2 } }
        disc(s, 11, 10).let { d -> d.take(3).forEach { s.owner[it] = 2 }; d.drop(3).take(3).forEach { s.owner[it] = 1 } }
        val a = army(s, 1, 1, 8, 10)
        val b = army(s, 2, 2, 11, 10)
        val t = Tuning()
        assertTrue(Hexes.distance(a.hex, b.hex, s.width) <= t.battleContactRadius)

        assertFalse(BattlePass.engaged(s, t, a, b))
        assertFalse(BattlePass.engaged(s, t, b, a))
    }

    @Test fun `trespassing but out of contact range is not engaged`() {
        val s = world()
        ownDisc(s, 5, 10, 2)
        s.owner[Hexes.id(5, 10, s.width)] = 1
        ownDisc(s, 12, 10, 2)
        val a = army(s, 1, 1, 5, 10)
        val b = army(s, 2, 2, 12, 10)
        val t = Tuning(battleContactRadius = 3)
        assertTrue(
            Hexes.distance(a.hex, b.hex, s.width) > t.battleContactRadius,
            "fixture must place them beyond contact range"
        )

        assertFalse(BattlePass.engaged(s, t, a, b))
    }

    @Test fun `forces of the same empire never engage`() {
        // Even standing on ground that would read as trespass for a foreigner.
        val s = world()
        ownDisc(s, 10, 10, 2)
        s.owner[Hexes.id(10, 10, s.width)] = 1
        val a = army(s, 1, 1, 10, 10)
        val b = army(s, 2, 1, 10, 11)

        assertFalse(BattlePass.engaged(s, Tuning(), a, b))
    }

    @Test fun `contact radius decides the same world both ways`() {
        // Behaviour under non-default tuning, not a default's value: one fixture, two radii.
        val s = world()
        ownDisc(s, 8, 10, 2)
        s.owner[Hexes.id(8, 10, s.width)] = 1   // A trespassing in B's pocket
        ownDisc(s, 11, 10, 2)
        val a = army(s, 1, 1, 8, 10)
        val b = army(s, 2, 2, 11, 10)
        val gap = Hexes.distance(a.hex, b.hex, s.width)

        assertFalse(BattlePass.engaged(s, Tuning(battleContactRadius = gap - 1), a, b))
        assertTrue(BattlePass.engaged(s, Tuning(battleContactRadius = gap + 1), a, b))
    }

    // --- attrition -------------------------------------------------------------------------

    /**
     * Two armies in a pocket fight: A's army stands on a single own hex surrounded by B's land,
     * B's army one hex away. Only A trespasses, which is enough for both to be engaged.
     */
    private fun duel(aStrength: Int, bStrength: Int): WorldState {
        val s = world()
        ownDisc(s, 10, 10, 2)
        s.owner[Hexes.id(10, 10, s.width)] = 1
        ownDisc(s, 11, 10, 2)
        s.armies += Army(1, 1, Hexes.id(10, 10, s.width), aStrength)
        s.armies += Army(2, 2, Hexes.id(11, 10, s.width), bStrength)
        return s
    }

    private fun strengthOf(s: WorldState, armyId: Int): Int =
        s.armies.first { it.id == armyId }.size

    /** Defaults for everything except the battle factors, so a duel's arithmetic is exact. */
    private fun flatTuning(
        attritionDivisor: Int = 10,
        garrisonDefenseFactor: Int = 100,
        homeGroundFactor: Int = 100,
        terrainBattleFactor: IntArray = IntArray(Terrain.COUNT) { 100 }
    ) = Tuning(
        attritionDivisor = attritionDivisor,
        garrisonDefenseFactor = garrisonDefenseFactor,
        homeGroundFactor = homeGroundFactor,
        terrainBattleFactor = terrainBattleFactor
    )

    @Test fun `even duel grinds both sides at the same rate`() {
        val s = duel(100, 100)
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        assertEquals(90, strengthOf(s, 1))
        assertEquals(90, strengthOf(s, 2))
    }

    @Test fun `the stronger side loses less and deals more`() {
        val s = duel(200, 100)
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        assertEquals(190, strengthOf(s, 1))   // took 100/10
        assertEquals(80, strengthOf(s, 2))    // took 200/10
    }

    @Test fun `losses come from PRE-battle strength, not applied sequentially`() {
        // If A's loss landed before B's was computed, B would take 190/10 = 19 and finish on 81.
        // Simultaneity is what makes 80 right, and it must not depend on iteration order.
        val s = duel(200, 100)
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        assertEquals(80, strengthOf(s, 2), "B's loss must come from A's pre-battle 200")
    }

    @Test fun `a losing exchange still costs at least one strength`() {
        // 5 vs 5 with divisor 10 is 0 by integer division; a floor of 1 stops a stalemate
        // lasting forever.
        val s = duel(5, 5)
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        assertEquals(4, strengthOf(s, 1))
        assertEquals(4, strengthOf(s, 2))
    }

    @Test fun `loss is capped at current strength so nothing goes negative`() {
        val s = duel(1, 1000)
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        assertTrue(s.armies.none { it.id == 1 }, "a force ground to zero should be gone")
    }

    @Test fun `garrison defense factor makes a dug-in garrison hit harder`() {
        val s = world()
        ownDisc(s, 10, 10, 2)
        s.owner[Hexes.id(10, 10, s.width)] = 1
        ownDisc(s, 11, 10, 2)
        s.armies += Army(1, 1, Hexes.id(10, 10, s.width), 100)
        s.garrisons += Garrison(2, 2, Hexes.id(11, 10, s.width), 50)

        BattlePass.run(s, flatTuning(garrisonDefenseFactor = 200), TickReport(s.tick))

        assertEquals(90, strengthOf(s, 1), "50 x 200% = 100 effective, /10 = 10 loss")
    }

    @Test fun `home ground factor lifts a force on its own majority disc`() {
        val s = duel(100, 100)
        BattlePass.run(s, flatTuning(homeGroundFactor = 200), TickReport(s.tick))
        assertEquals(80, strengthOf(s, 1), "B fought at 100 x 200% = 200 effective")
        assertEquals(90, strengthOf(s, 2), "A is in the pocket, so no home ground")
    }

    @Test fun `terrain battle factor keys off each force's own hex`() {
        val s = duel(100, 100)
        s.terrain[Hexes.id(10, 10, s.width)] = Terrain.FOREST.toByte()
        val factors = IntArray(Terrain.COUNT) { 100 }
        factors[Terrain.FOREST] = 200

        BattlePass.run(s, flatTuning(terrainBattleFactor = factors), TickReport(s.tick))

        assertEquals(90, strengthOf(s, 1), "A takes B's plain 100/10")
        assertEquals(80, strengthOf(s, 2), "B takes A's forest-doubled 200/10")
    }

    @Test fun `factors multiply in a fixed order`() {
        // B: 100 x 150% = 150, x 200% = 300 -> A takes 30.
        val s = duel(100, 100)
        s.terrain[Hexes.id(11, 10, s.width)] = Terrain.FOREST.toByte()
        val factors = IntArray(Terrain.COUNT) { 100 }
        factors[Terrain.FOREST] = 200

        BattlePass.run(s, flatTuning(homeGroundFactor = 150, terrainBattleFactor = factors), TickReport(s.tick))

        assertEquals(70, strengthOf(s, 1), "B: home 150% then forest 200% = 300 effective")
    }

    @Test fun `incoming damage from several enemies sums`() {
        val s = world()
        ownDisc(s, 10, 10, 2)
        s.owner[Hexes.id(10, 10, s.width)] = 1
        ownDisc(s, 11, 10, 2)
        ownDisc(s, 9, 10, 2)
        s.armies += Army(1, 1, Hexes.id(10, 10, s.width), 500)
        s.armies += Army(2, 2, Hexes.id(11, 10, s.width), 100)
        s.armies += Army(3, 2, Hexes.id(9, 10, s.width), 100)

        BattlePass.run(s, flatTuning(), TickReport(s.tick))

        assertEquals(480, strengthOf(s, 1), "200 incoming / 10")
    }


    // --- death and events --------------------------------------------------------------------

    private fun eventsOf(r: TickReport, empireId: Int): List<ReportEvent> = r.empire(empireId).events

    // --- #981: a force's blow is split across the forces it fights ----------------------------

    /**
     * Splitting a force into several armies multiplied the damage it took (issue #981, a production
     * player's report): the enemy hit EVERY one of them with its full strength. Georg's ruling: G's
     * blow is shared among the forces it fights, pro rata by their strength — so the damage you take
     * no longer depends on how you split. On neutral ground nobody is at home, so every rival pair
     * in range is engaged (#957), and no home-ground factor applies.
     */
    private fun onNeutral(enemy: Int, mine: List<Int>): WorldState {
        val s = world()
        s.armies += Army(100, 2, Hexes.id(10, 10, s.width), enemy)
        val spots = listOf(Hexes.id(11, 10, s.width), Hexes.id(9, 10, s.width), Hexes.id(10, 11, s.width))
        mine.forEachIndexed { i, str -> s.armies += Army(i + 1, 1, spots[i], str) }
        return s
    }

    @Test fun `one 300 army and three 100 armies take the same blow from a 100 enemy (issue 981)`() {
        val one = onNeutral(100, listOf(300))
        BattlePass.run(one, flatTuning(), TickReport(one.tick))
        assertEquals(290, strengthOf(one, 1), "the whole 100 lands on the one army: loss 10")
        assertEquals(70, strengthOf(one, 100), "and it takes 30")

        val three = onNeutral(100, listOf(100, 100, 100))
        BattlePass.run(three, flatTuning(), TickReport(three.tick))
        // The 100 splits 34/33/33 (summing exactly); each loss is then floored: 3 + 3 + 3 = 9.
        assertEquals(listOf(97, 97, 97), (1..3).map { strengthOf(three, it) })
        assertEquals(70, strengthOf(three, 100), "the enemy still takes 30 — dealt damage was always summed")
    }

    @Test fun `an uneven split shares the blow pro rata by strength (issue 981)`() {
        val s = onNeutral(90, listOf(200, 100))
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        // 90 splits 60 / 30.
        assertEquals(194, strengthOf(s, 1))
        assertEquals(97, strengthOf(s, 2))
    }

    @Test fun `shares sum exactly to the blow, the remainder going deterministically (issue 981)`() {
        // attritionDivisor 1 makes each loss equal to its incoming share, so the shares are visible.
        val s = onNeutral(100, listOf(100, 100, 100))
        BattlePass.run(s, flatTuning(attritionDivisor = 1), TickReport(s.tick))
        // 100 × 100/300 = 33.33 each: floors 33+33+33 = 99, the 1 left over to the first in order.
        assertEquals(listOf(66, 67, 67), (1..3).map { strengthOf(s, it) })

        val again = onNeutral(100, listOf(100, 100, 100))
        BattlePass.run(again, flatTuning(attritionDivisor = 1), TickReport(again.tick))
        assertEquals((1..3).map { strengthOf(s, it) }, (1..3).map { strengthOf(again, it) }, "deterministic")
    }

    @Test fun `a force ground to zero is removed by BattlePass itself`() {
        // Not left for CapturePass: EmissionPass coerces emission strength to a minimum of 1, so
        // a dead force still in the list would go on projecting control THIS tick.
        val s = duel(1, 1000)
        BattlePass.run(s, flatTuning(), TickReport(s.tick))
        assertTrue(s.armies.none { it.id == 1 })
        assertTrue(s.armies.any { it.id == 2 }, "the survivor stays")
    }

    @Test fun `ForceDestroyed reaches the owner and every engaged enemy`() {
        val s = duel(1, 1000)
        val r = TickReport(s.tick)
        BattlePass.run(s, flatTuning(), r)

        val owners = eventsOf(r, 1).filterIsInstance<ReportEvent.ForceDestroyed>()
        val enemies = eventsOf(r, 2).filterIsInstance<ReportEvent.ForceDestroyed>()
        assertEquals(1, owners.size, "the loser hears about its own dead")
        assertEquals(1, enemies.size, "so does the empire that killed it")
        assertEquals(owners[0], enemies[0], "both sides see the same facts")
        assertEquals(1, owners[0].forceId)
        assertEquals(ForceKind.ARMY, owners[0].kind)
        assertEquals(listOf(2), owners[0].byEmpireIds)
        assertEquals(Hexes.id(10, 10, s.width), owners[0].hex)
    }

    @Test fun `a destroyed force still appears in this tick's exchange`() {
        // The cull happens after reporting, so the tick that kills you is still a tick you fought.
        val s = duel(1, 1000)
        val r = TickReport(s.tick)
        BattlePass.run(s, flatTuning(), r)

        val ticks = eventsOf(r, 1).filterIsInstance<ReportEvent.BattleTick>()
        assertEquals(1, ticks.size)
        assertEquals(1, ticks[0].lossTaken, "capped at the 1 strength it had")
        assertEquals(0, ticks[0].strengthAfter)
    }

    @Test fun `BattleTick carries the hex its own force fought from (issue 882)`() {
        // A static siege's middle ticks have no march and no kill, so nothing else in the report
        // says where the fight was. Each side's copy carries its OWN hex: contact reaches across
        // battleContactRadius, so the two sides of one exchange can stand on different hexes.
        val s = duel(200, 100)
        val r = TickReport(s.tick)
        BattlePass.run(s, flatTuning(), r)

        assertEquals(Hexes.id(10, 10, s.width), eventsOf(r, 1).filterIsInstance<ReportEvent.BattleTick>().single().hex)
        assertEquals(Hexes.id(11, 10, s.width), eventsOf(r, 2).filterIsInstance<ReportEvent.BattleTick>().single().hex)
    }

    @Test fun `a garrison's BattleTick carries the hex it holds (issue 882)`() {
        val s = world()
        ownDisc(s, 10, 10, 2)
        s.owner[Hexes.id(10, 10, s.width)] = 1
        ownDisc(s, 11, 10, 2)
        s.armies += Army(1, 1, Hexes.id(10, 10, s.width), 100)
        s.garrisons += Garrison(2, 2, Hexes.id(11, 10, s.width), 50)
        val r = TickReport(s.tick)

        BattlePass.run(s, flatTuning(), r)

        val g = eventsOf(r, 2).filterIsInstance<ReportEvent.BattleTick>().single()
        assertEquals(ForceKind.GARRISON, g.kind)
        assertEquals(Hexes.id(11, 10, s.width), g.hex)
    }

    @Test fun `BattleTick names the opponent and what it lost`() {
        val s = duel(200, 100)
        val r = TickReport(s.tick)
        BattlePass.run(s, flatTuning(), r)

        val a = eventsOf(r, 1).filterIsInstance<ReportEvent.BattleTick>().single()
        assertEquals(10, a.lossTaken)
        assertEquals(190, a.strengthAfter)
        assertEquals(1, a.opponents.size)
        val foe = a.opponents.single()
        assertEquals(2, foe.empireId)
        assertEquals(2, foe.forceId)
        assertEquals(20, foe.lossInflicted, "what the opponent lost, from A's point of view")
        assertEquals(80, foe.strengthAfter)
    }

    @Test fun `an unengaged force produces no events and takes no loss`() {
        val s = world()
        ownDisc(s, 3, 3, 1)
        s.armies += Army(1, 1, Hexes.id(3, 3, s.width), 100)
        val r = TickReport(s.tick)

        BattlePass.run(s, flatTuning(), r)

        assertEquals(100, strengthOf(s, 1))
        assertTrue(eventsOf(r, 1).isEmpty())
    }

    // --- unit types: the blow by the kind of target, losses across the types -------------------

    /**
     * Realm 1's army 1 of [mine] at (5, 5) against realm 2, all within contact: an army per entry
     * of [armies], ids from 11, and a garrison, id 21, when [garrison] is not zero. Nothing is
     * owned, so everyone fights and no home-ground factor applies.
     */
    private fun clash(mine: IntArray, armies: List<IntArray> = emptyList(), garrison: Int = 0): WorldState {
        val s = world()
        s.armies += Army(1, 1, Hexes.id(5, 5, s.width), mine.copyOf())
        val spots = listOf(Hexes.id(6, 5, s.width), Hexes.id(4, 5, s.width))
        armies.forEachIndexed { i, counts -> s.armies += Army(11 + i, 2, spots[i], counts.copyOf()) }
        if (garrison > 0) s.garrisons += Garrison(21, 2, Hexes.id(5, 6, s.width), garrison)
        return s
    }

    private fun countsOf(s: WorldState, armyId: Int): List<Int> =
        s.armies.first { it.id == armyId }.counts.toList()

    private fun garrisonOf(s: WorldState): Int = s.garrisons.single().strength

    @Test fun `infantry hits a garrison as it always did`() {
        val s = clash(UnitTypes.counts(infantry = 100), garrison = 200)
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(190, garrisonOf(s))
        assertEquals(listOf(70, 0, 0), countsOf(s, 1), "a garrison of 200 at 150% is 300")
    }

    @Test fun `infantry facing armies and a garrison at once keeps exact shares`() {
        // Its blow is the same against both kinds, so the unit left over by the floors still lands.
        val hundred = UnitTypes.counts(infantry = 100)
        val s = clash(hundred, armies = listOf(hundred, hundred), garrison = 100)
        BattlePass.run(s, flatTuning(attritionDivisor = 1), TickReport(s.tick))
        assertEquals(listOf(66, 67), listOf(strengthOf(s, 11), strengthOf(s, 12)))
        assertEquals(67, garrisonOf(s))
    }

    @Test fun `siege troops break a garrison and die to it like anyone else`() {
        val s = clash(UnitTypes.counts(siege = 100), garrison = 200)
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(150, garrisonOf(s), "100 at 500%")
        assertEquals(listOf(0, 0, 70), countsOf(s, 1))
    }

    @Test fun `cavalry hits a garrison at half`() {
        val s = clash(UnitTypes.counts(cavalry = 100), garrison = 200)
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(195, garrisonOf(s))
        assertEquals(listOf(0, 70, 0), countsOf(s, 1))
    }

    @Test fun `cavalry loses a field battle to as many infantry`() {
        val s = clash(UnitTypes.counts(cavalry = 100), armies = listOf(UnitTypes.counts(infantry = 100)))
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(94, strengthOf(s, 11), "100 at 60%")
        assertEquals(listOf(0, 90, 0), countsOf(s, 1))
    }

    @Test fun `blows that differ by the kind of target keep their floored shares`() {
        // 600 against the army and 500 against the garrison: 409 and 159, rounded down. There is
        // no one blow for the shares to add up to; a top-up would cost them 41 and 16.
        val s = clash(
            UnitTypes.counts(cavalry = 1_000), armies = listOf(UnitTypes.counts(infantry = 150)), garrison = 70,
        )
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(110, strengthOf(s, 11))
        assertEquals(55, garrisonOf(s))
        assertEquals(listOf(0, 975, 0), countsOf(s, 1))
    }

    @Test fun `a mixed army adds up its types' blows and spreads its loss over them`() {
        val s = clash(
            UnitTypes.counts(infantry = 60, cavalry = 30, siege = 10),
            armies = listOf(UnitTypes.counts(infantry = 150)),
        )
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(142, strengthOf(s, 11), "60 + 18 + 2 = 80")
        assertEquals(listOf(51, 25, 9), countsOf(s, 1), "15 lost: 9, 4.5 and 1.5, the odd unit to the lower id")
    }

    @Test fun `BattleTick says what each type lost and has left, on both sides' copies`() {
        val s = clash(
            UnitTypes.counts(infantry = 60, cavalry = 30, siege = 10),
            armies = listOf(UnitTypes.counts(infantry = 150)),
        )
        val r = TickReport(s.tick)
        BattlePass.run(s, Tuning(), r)

        val mine = eventsOf(r, 1).filterIsInstance<ReportEvent.BattleTick>().single()
        assertEquals(listOf(9, 5, 1), mine.lossByType)
        assertEquals(listOf(51, 25, 9), mine.countsAfter)
        assertEquals(listOf(8, 0, 0), mine.opponents.single().lossByType)
        assertEquals(listOf(142, 0, 0), mine.opponents.single().countsAfter)

        val theirs = eventsOf(r, 2).filterIsInstance<ReportEvent.BattleTick>().single()
        assertEquals(listOf(8, 0, 0), theirs.lossByType)
        assertEquals(listOf(142, 0, 0), theirs.countsAfter)
        assertEquals(listOf(9, 5, 1), theirs.opponents.single().lossByType)
        assertEquals(listOf(51, 25, 9), theirs.opponents.single().countsAfter)
    }

    @Test fun `a garrison's BattleTick has no unit types, on either side's copy`() {
        val s = clash(UnitTypes.counts(siege = 100), garrison = 200)
        val r = TickReport(s.tick)
        BattlePass.run(s, Tuning(), r)

        val garrison = eventsOf(r, 2).filterIsInstance<ReportEvent.BattleTick>().single()
        assertNull(garrison.lossByType)
        assertNull(garrison.countsAfter)
        assertEquals(listOf(0, 0, 30), garrison.opponents.single().lossByType)
        val asOpponent = eventsOf(r, 1).filterIsInstance<ReportEvent.BattleTick>().single().opponents.single()
        assertNull(asOpponent.lossByType)
        assertNull(asOpponent.countsAfter)
    }

    @Test fun `any army whose blow is the same against every target keeps exact shares`() {
        val s = clash(
            UnitTypes.counts(cavalry = 100),
            armies = listOf(UnitTypes.counts(infantry = 100), UnitTypes.counts(infantry = 70)),
        )
        BattlePass.run(s, flatTuning(attritionDivisor = 1), TickReport(s.tick))
        // 60 splits 35.3 / 24.7; the floors alone would leave the second army with 46.
        assertEquals(listOf(65, 45), listOf(strengthOf(s, 11), strengthOf(s, 12)))
    }

    @Test fun `home ground lifts a typed blow`() {
        val s = world()
        ownDisc(s, 5, 5, 1)
        s.armies += Army(1, 1, Hexes.id(5, 5, s.width), UnitTypes.counts(cavalry = 100))
        s.armies += Army(2, 2, Hexes.id(7, 5, s.width), 100)
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(93, strengthOf(s, 2), "60 at 125% is 75")
        assertEquals(90, strengthOf(s, 1))
    }

    @Test fun `five million siege troops destroy a garrison of two million in one pass`() {
        // Their blow is 25 million, which no longer fits an Int once a percentage multiplies it.
        val s = clash(UnitTypes.counts(siege = 5_000_000), garrison = 2_000_000)
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertTrue(s.garrisons.isEmpty(), "left standing with ${s.garrisons.firstOrNull()?.strength}")
    }

    @Test fun `shares go by size, not by power, also when a target is not infantry`() {
        // A blow of 100 over 200 bodies is half each. Shared by power (60 and 100) the cavalry
        // would keep 62 and the infantry 38.
        val s = clash(
            UnitTypes.counts(infantry = 100),
            armies = listOf(UnitTypes.counts(cavalry = 100), UnitTypes.counts(infantry = 100)),
        )
        BattlePass.run(s, flatTuning(attritionDivisor = 1), TickReport(s.tick))
        assertEquals(listOf(0, 50, 0), countsOf(s, 11))
        assertEquals(listOf(50, 0, 0), countsOf(s, 12))
    }

    @Test fun `whether the blow is one blow is asked after the factors`() {
        // 107 against the army and 106 against the garrison, and 53 against both on 50% ground:
        // one blow, so the unit the floors of 31 and 21 leave over still lands, on the garrison.
        val s = clash(
            UnitTypes.counts(infantry = 101, cavalry = 10),
            armies = listOf(UnitTypes.counts(infantry = 100)), garrison = 70,
        )
        s.terrain[s.armies.first { it.id == 1 }.hex] = Terrain.FOREST.toByte()
        val factors = IntArray(Terrain.COUNT) { 100 }
        factors[Terrain.FOREST] = 50

        BattlePass.run(s, flatTuning(attritionDivisor = 1, terrainBattleFactor = factors), TickReport(s.tick))

        assertEquals(69, strengthOf(s, 11))
        assertEquals(48, garrisonOf(s))
    }

    @Test fun `against several realms the shares keep their floors`() {
        // 58.8 and 41.2 of a blow of 100; a top-up would cost realm 2's army 59.
        val s = world()
        s.empires += Empire(3, "C", 200, 100)
        s.armies += Army(1, 1, Hexes.id(10, 10, s.width), 100)
        s.armies += Army(2, 2, Hexes.id(7, 10, s.width), 100)
        s.armies += Army(3, 3, Hexes.id(13, 10, s.width), 70)

        BattlePass.run(s, flatTuning(attritionDivisor = 1), TickReport(s.tick))

        assertEquals(42, strengthOf(s, 2))
        assertEquals(29, strengthOf(s, 3))
    }

    @Test fun `a garrison of twenty million lands its whole blow`() {
        // Twenty million times 150 does not fit an Int; the blow is 30 million, a tenth of it lost.
        val s = clash(UnitTypes.counts(infantry = 5_000_000), garrison = 20_000_000)
        BattlePass.run(s, Tuning(), TickReport(s.tick))
        assertEquals(2_000_000, strengthOf(s, 1))
    }

    @Test fun `a destroyed army's BattleTick lists all it had as lost, and nothing left`() {
        val s = clash(
            UnitTypes.counts(infantry = 3, cavalry = 2, siege = 1),
            armies = listOf(UnitTypes.counts(infantry = 150)),
        )
        val r = TickReport(s.tick)
        BattlePass.run(s, Tuning(), r)

        assertTrue(s.armies.none { it.id == 1 })
        val mine = eventsOf(r, 1).filterIsInstance<ReportEvent.BattleTick>().single()
        assertEquals(listOf(3, 2, 1), mine.lossByType)
        assertEquals(listOf(0, 0, 0), mine.countsAfter)
        val asOpponent = eventsOf(r, 2).filterIsInstance<ReportEvent.BattleTick>().single().opponents.single()
        assertEquals(listOf(3, 2, 1), asOpponent.lossByType)
        assertEquals(listOf(0, 0, 0), asOpponent.countsAfter)
    }

    // --- combatants ------------------------------------------------------------------------

    @Test fun `combatants lists armies then garrisons, each by ascending id, alive only`() {
        val s = world()
        s.empires += Empire(3, "C", 200, 100).also { it.eliminated = true }
        s.armies += Army(5, 1, Hexes.id(1, 1, s.width), 100)
        s.armies += Army(2, 2, Hexes.id(2, 2, s.width), 100)
        s.armies += Army(9, 3, Hexes.id(3, 3, s.width), 100)   // eliminated empire
        s.armies += Army(7, 1, Hexes.id(4, 4, s.width), 0)     // already dead
        s.garrisons += Garrison(8, 2, Hexes.id(5, 5, s.width), 50)
        s.garrisons += Garrison(4, 1, Hexes.id(6, 6, s.width), 50)

        val got = BattlePass.combatants(s, Tuning()).map { it.kind to it.id }

        assertEquals(
            listOf(
                ForceKind.ARMY to 2, ForceKind.ARMY to 5,
                ForceKind.GARRISON to 4, ForceKind.GARRISON to 8
            ),
            got
        )
    }

    @Test fun `a corner hex counts only its real neighbours`() {
        // Off-map hexes must not be counted as anything — including as neutral padding that
        // would dilute a majority. A corner disc is 4 hexes, not 7.
        val s = world()
        val corner = Hexes.id(0, 0, s.width)
        val d = disc(s, 0, 0)
        assertTrue(d.size < 7, "a corner disc has fewer than 7 hexes; got ${d.size}")
        d.forEach { s.owner[it] = 2 }
        s.owner[corner] = 1

        assertTrue(BattlePass.trespassing(s, corner, own = 1, x = 2))
    }

    // --- pipeline integration and determinism ------------------------------------------------

    /**
     * A 200-strength invader sitting in a pocket of the defender's land, with a 100-strength
     * defender adjacent. Built through the real pipeline so the interaction with the other
     * passes is what is under test, not BattlePass in isolation.
     */
    private fun invasionWorld(): WorldState {
        val s = WorldState.empty(20, 20, 7L)
        s.terrain.fill(Terrain.PLAINS.toByte())
        s.empires += Empire(1, "A", Hexes.id(2, 2, 20), 10_000)
        s.empires += Empire(2, "B", Hexes.id(17, 17, 20), 10_000)
        // B owns the middle; A owns a corner and its capital, so both empires hold real ground.
        for (y in 8 until 14) for (x in 8 until 14) {
            val id = Hexes.id(x, y, 20); s.owner[id] = 2; s.control[id] = 100
        }
        for (y in 0 until 5) for (x in 0 until 5) {
            val id = Hexes.id(x, y, 20); s.owner[id] = 1; s.control[id] = 100
        }
        val cap2 = Hexes.id(17, 17, 20); s.owner[cap2] = 2; s.control[cap2] = 100
        s.armies += Army(1, 1, Hexes.id(10, 10, 20), 200)   // invader, deep in B's land
        s.armies += Army(2, 2, Hexes.id(11, 10, 20), 100)   // defender
        return s
    }

    @Test fun `an invader destroys the defenders and the existing passes hand it the ground`() {
        val s = invasionWorld()
        val t = Tuning(frontNoiseAmplitude = 0)
        val defenderHex = Hexes.id(11, 10, s.width)

        var ticksToKill = -1
        for (i in 1..6) {
            TickPipeline.tick(s, emptyList(), t)
            if (s.armies.none { it.id == 2 }) { ticksToKill = i; break }
        }

        assertTrue(ticksToKill in 1..6, "defender should die within 6 ticks; got $ticksToKill")
        assertTrue(s.armies.any { it.id == 1 }, "the invader survives")
        assertTrue(strengthOf(s, 1) > 140, "and is still a real force: ${strengthOf(s, 1)}")

        // Now the ground: with the defenders gone, the existing passes do the conquering.
        repeat(12) { TickPipeline.tick(s, emptyList(), t) }
        assertEquals(
            1, s.owner[defenderHex],
            "the hex the defender died on should end up the invader's"
        )
    }

    @Test fun `the same world and seed produce identical state and identical events`() {
        fun runOnce(): Pair<List<String>, List<ReportEvent>> {
            val s = invasionWorld()
            val t = Tuning(frontNoiseAmplitude = 0)
            val events = mutableListOf<ReportEvent>()
            repeat(4) {
                val r = TickPipeline.tick(s, emptyList(), t)
                for (id in s.empires.map { e -> e.id }.sorted()) events += r.empire(id).events
            }
            val snapshot = listOf(
                s.owner.toIntArray().joinToString(","),
                s.control.joinToString(","),
                s.armies.sortedBy { it.id }.joinToString(",") { "${it.id}:${it.hex}:${it.size}" },
                s.garrisons.sortedBy { it.id }.joinToString(",") { "${it.id}:${it.hex}:${it.strength}" }
            )
            return snapshot to events
        }

        val (snapA, eventsA) = runOnce()
        val (snapB, eventsB) = runOnce()

        assertEquals(snapA, snapB, "world state must be reproducible")
        assertEquals(eventsA, eventsB, "and so must the events")
        assertTrue(eventsA.isNotEmpty(), "the fixture must actually produce events")
    }
}
