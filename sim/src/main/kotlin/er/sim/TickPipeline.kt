package er.sim

import er.sim.pass.ArmySupplyPass
import er.sim.pass.BattlePass
import er.sim.pass.ForceKind
import er.sim.pass.CapturePass
import er.sim.pass.CityCapturePass
import er.sim.pass.DiscoveryPass
import er.sim.pass.EmissionPass
import er.sim.pass.FrontPass
import er.sim.pass.IncomePass
import er.sim.pass.MovementPass
import er.sim.pass.SupplyDecayPass

object TickPipeline {
    /**
     * Empires placed since the last tick, told to the whole map (issue #774) — and told ONCE, by
     * whoever gets there first.
     *
     * Self-clearing: `announced` is the world's memory that the news is still owed, which is why
     * it is persisted. The placement happens BETWEEN ticks, on the respawn and admin-spawn routes,
     * so the news has to survive until someone tells it.
     *
     * Public and separate from [tick] because that someone is now the spawn path itself (issue
     * #935): until it could call this, a respawn announced itself to nobody until the next tick
     * ran. Two copies of the loop would be two wordings of one board change, which is exactly what
     * #774 was filed about.
     */
    fun announceNewEmpires(s: WorldState, r: TickReport) {
        for (empire in s.empires) {
            if (empire.announced) continue
            empire.announced = true
            val event = ReportEvent.EmpireCreated(empire.id)
            for (other in s.empires) {
                if (!other.eliminated) r.empire(other.id).events += event
            }
        }
    }

    /** Advances state by one tick in place. Orders are applied first, then passes
        in fixed order. Throws IllegalStateException on invariant violation when
        checkInvariants=true (callers: tests+dev true, prod true too — the server
        catches it and refuses to commit the tick). */
    fun tick(s: WorldState, orders: List<Order>, t: Tuning,
              checkInvariants: Boolean = true): TickReport {
        val r = TickReport(s.tick)

        // Who held each discovered city before anything moved (issue #693). Taken here rather than
        // inside a pass because the comparison spans the WHOLE tick: emission, fronts, decay and a
        // falling capital can each move that ground.
        val citiesBefore = CityCapturePass.before(s)

        // Empires placed since the last tick, told to the whole map (issue #774). Before the
        // orders, so an arrival leads the events it brought with it.
        announceNewEmpires(s, r)

        for (order in orders) applyOrder(s, order, t, r)

        IncomePass.run(s, t, r)
        MovementPass.run(s, t, r)
        // After movement, before emission: forces fight where movement left them, and anything
        // destroyed is culled before EmissionPass can project control on its behalf.
        BattlePass.run(s, t, r)
        EmissionPass.run(s, t, r)
        FrontPass.run(s, t, r)
        // After every pass that can move ground, before decay: rule (b) reads ownership as this
        // tick leaves it, so a city taken this tick is found this tick rather than next (#645).
        DiscoveryPass.run(s, t, r)
        SupplyDecayPass.run(s, t, r)
        // After every pass that moves land, so that a line cut this tick is cut this tick; before the
        // pass that removes the dead and eliminates realms, so that a realm whose last army starves
        // is judged without it (design 6.2).
        ArmySupplyPass.run(s, t, r)
        CapturePass.run(s, t, r)
        // After CapturePass, which is itself capable of moving a city's ground: a capital that
        // falls reverts its empire's hexes, and the cities standing on them change hands with it.
        CityCapturePass.run(s, citiesBefore, r)

        // Territory summary last, once every pass that can move ground has run. Emitted per
        // empire that has a report, so an empire with a quiet tick still gets its zero line and
        // the story can say "nothing changed hands" rather than staying silent.
        for (empireId in r.perEmpire.keys.sorted()) {
            val report = r.empire(empireId)
            report.events += ReportEvent.TerritoryDelta(report.hexesGained, report.hexesLost)
            val rivals = (report.takenFrom.keys + report.lostTo.keys).sorted()
            for (rival in rivals) {
                report.events += ReportEvent.TerritoryExchange(
                    empireId = rival,
                    takenFromThem = report.takenFrom[rival] ?: 0,
                    lostToThem = report.lostTo[rival] ?: 0
                )
            }
        }

        s.tick++

        if (checkInvariants) checkInvariants(s)

        return r
    }

    private fun applyOrder(s: WorldState, order: Order, t: Tuning, r: TickReport) {
        when (order) {
            is RecruitArmy -> applyRecruitArmy(s, order, t, r)
            is ReinforceArmy -> applyReinforceArmy(s, order, t, r)
            is BuildGarrison -> applyBuildGarrison(s, order, t, r)
            is SplitArmy -> applySplitArmy(s, order, t, r)
            is MergeArmies -> applyMergeArmies(s, order, t, r)
            is MoveArmy -> applyMoveArmy(s, order, r)
            is DisbandArmy -> applyDisbandArmy(s, order, r)
            is DisbandGarrison -> applyDisbandGarrison(s, order, r)
        }
    }

    private fun applyRecruitArmy(s: WorldState, order: RecruitArmy, t: Tuning, r: TickReport) {
        val empire = s.empire(order.empireId)
        if (empire == null || empire.eliminated) {
            r.empire(order.empireId).notes.add("recruit: empire not found or eliminated")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("recruit", "empire not found or eliminated")
            return
        }
        val counts = UnitTypes.normalize(order.counts)
        if (counts == null) {
            r.empire(order.empireId).notes.add("recruit: strength must be positive")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("recruit", "strength must be positive")
            return
        }
        val cost = Composition.cost(counts, t)
        if (empire.treasury < cost) {
            r.empire(order.empireId).notes.add("recruit: cannot afford")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("recruit", "cannot afford")
            return
        }
        if (s.owner[empire.capitalHex] != empire.id) {
            r.empire(order.empireId).notes.add("recruit: capital not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("recruit", "capital not owned")
            return
        }
        empire.treasury -= cost.toInt()
        val army = Army(s.nextEntityId++, empire.id, empire.capitalHex, counts)
        s.armies += army
        r.empire(empire.id).events += ReportEvent.OrderApplied(
            "recruit", strength = army.size, hex = empire.capitalHex, forceId = army.id,
            counts = counts.toList(), countsAfter = army.counts.toList()
        )
    }

    private fun applyReinforceArmy(s: WorldState, order: ReinforceArmy, t: Tuning, r: TickReport) {
        val empire = s.empire(order.empireId)
        if (empire == null || empire.eliminated) {
            r.empire(order.empireId).notes.add("reinforce: empire not found or eliminated")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("reinforce", "empire not found or eliminated")
            return
        }
        val army = s.armies.firstOrNull { it.id == order.armyId }
        if (army == null || army.empireId != order.empireId) {
            r.empire(order.empireId).notes.add("reinforce: army not found or not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("reinforce", "army not found or not owned")
            return
        }
        if (army.hex != empire.capitalHex) {
            r.empire(order.empireId).notes.add("reinforce: army not at capital")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("reinforce", "army not at capital")
            return
        }
        if (s.owner[empire.capitalHex] != empire.id) {
            r.empire(order.empireId).notes.add("reinforce: capital not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("reinforce", "capital not owned")
            return
        }
        val counts = UnitTypes.normalize(order.counts)
        if (counts == null) {
            r.empire(order.empireId).notes.add("reinforce: amount must be positive")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("reinforce", "amount must be positive")
            return
        }
        if (!fitsOneArmy(army.counts, counts)) return reject(r, order, "reinforce", TOO_MANY_UNITS)
        val cost = Composition.cost(counts, t)
        if (empire.treasury < cost) {
            r.empire(order.empireId).notes.add("reinforce: cannot afford")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("reinforce", "cannot afford")
            return
        }
        empire.treasury -= cost.toInt()
        // Reinforcements arrive with a full stock (D38); weighed by the size from before they are added.
        army.stock = averagedStock(army.stockLevel(t), army.size, t.stockMax, Composition.size(counts))
        army.add(counts)
        r.empire(empire.id).events += ReportEvent.OrderApplied(
            "reinforce", strength = Composition.size(counts), hex = army.hex, forceId = army.id,
            counts = counts.toList(), countsAfter = army.counts.toList()
        )
    }

    private fun applyBuildGarrison(s: WorldState, order: BuildGarrison, t: Tuning, r: TickReport) {
        val empire = s.empire(order.empireId)
        if (empire == null || empire.eliminated) {
            r.empire(order.empireId).notes.add("build garrison: empire not found or eliminated")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("garrison", "empire not found or eliminated")
            return
        }
        if (order.hex !in 0 until s.size || s.owner[order.hex] != empire.id) {
            r.empire(order.empireId).notes.add("build garrison: hex not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("garrison", "hex not owned")
            return
        }
        if (s.terrain[order.hex].toInt() == Terrain.WATER) {
            r.empire(order.empireId).notes.add("build garrison: hex is water")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("garrison", "hex is water")
            return
        }
        if (s.garrisons.any { it.hex == order.hex }) {
            r.empire(order.empireId).notes.add("build garrison: garrison already exists")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("garrison", "garrison already exists")
            return
        }
        if (order.strength <= 0) {
            r.empire(order.empireId).notes.add("build garrison: strength must be positive")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("garrison", "strength must be positive")
            return
        }
        val cost = order.strength * t.garrisonCostPerStrength
        if (empire.treasury < cost) {
            r.empire(order.empireId).notes.add("build garrison: cannot afford")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("garrison", "cannot afford")
            return
        }
        empire.treasury -= cost
        val garrison = Garrison(s.nextEntityId++, empire.id, order.hex, order.strength)
        s.garrisons += garrison
        r.empire(empire.id).events += ReportEvent.OrderApplied(
            "garrison", strength = order.strength, hex = order.hex, forceId = garrison.id
        )
    }

    private fun applyMoveArmy(s: WorldState, order: MoveArmy, r: TickReport) {
        val army = s.armies.firstOrNull { it.id == order.armyId }
        if (army == null || army.empireId != order.empireId) {
            r.empire(order.empireId).notes.add("move: army not found or not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("move", "army not found or not owned")
            return
        }
        army.path.clear()
        army.path.addAll(order.path)
        r.empire(order.empireId).events += ReportEvent.OrderApplied(
            "move", strength = null, hex = order.path.lastOrNull(), forceId = army.id
        )
    }

    private fun applySplitArmy(s: WorldState, order: SplitArmy, t: Tuning, r: TickReport) {
        val parent = s.armies.firstOrNull { it.id == order.armyId }
        if (parent == null || parent.empireId != order.empireId) return reject(r, order, "split", ARMY_NOT_OWNED)
        val counts = UnitTypes.normalize(order.counts) ?: return reject(r, order, "split", "counts invalid")
        if (counts.indices.any { counts[it] > parent.counts[it] }) return reject(r, order, "split", "not enough units")
        // At least one unit whatever the tuning says: with splitMinUnits = 0 a split could take the whole
        // army, and CapturePass would report the empty parent lost to "bankruptcy" in a solvent realm.
        val fewest = maxOf(1, t.splitMinUnits)
        val detachedSize = Composition.size(counts)
        if (detachedSize < fewest || parent.size - detachedSize < fewest) {
            return reject(r, order, "split", "half too small")
        }

        for (i in counts.indices) parent.counts[i] -= counts[i]
        val detached = Army(s.nextEntityId++, parent.empireId, parent.hex, counts, ArrayDeque(order.path))
        // The parent's connection too: a detachment of a cut-off army is not newly cut off.
        detached.stock = parent.stock
        detached.connected = parent.connected
        s.armies += detached
        r.empire(order.empireId).events += ReportEvent.OrderApplied(
            "split", strength = detachedSize, hex = parent.hex, forceId = parent.id,
            counts = counts.toList(), countsAfter = parent.counts.toList(), otherForceId = detached.id
        )
    }

    private fun applyMergeArmies(s: WorldState, order: MergeArmies, t: Tuning, r: TickReport) {
        val army = s.armies.firstOrNull { it.id == order.armyId }
        val into = s.armies.firstOrNull { it.id == order.intoArmyId }
        if (army == null || army.empireId != order.empireId || into == null || into.empireId != order.empireId) {
            return reject(r, order, "merge", ARMY_NOT_OWNED)
        }
        if (army === into) return reject(r, order, "merge", "cannot merge an army with itself")
        if (army.hex != into.hex) return reject(r, order, "merge", "armies not on the same hex")
        if (!fitsOneArmy(into.counts, army.counts)) return reject(r, order, "merge", TOO_MANY_UNITS)

        // Weighed by the sizes from before the units are added.
        into.stock = averagedStock(into.stockLevel(t), into.size, army.stockLevel(t), army.size)
        into.add(army.counts)
        // No ForceLost: nobody died, and the units are all still there under the other id.
        s.armies.remove(army)
        r.empire(order.empireId).events += ReportEvent.OrderApplied(
            "merge", strength = army.size, hex = into.hex, forceId = into.id,
            counts = army.counts.toList(), countsAfter = into.counts.toList(), otherForceId = army.id
        )
    }

    /**
     * Two stock levels averaged by size, rounded down ([level] when neither side has a unit): what a merge
     * and a reinforce both leave. In Long, since the products pass Int.
     */
    private fun averagedStock(level: Int, size: Int, otherLevel: Int, otherSize: Int): Int {
        val units = size.toLong() + otherSize
        if (units == 0L) return level   // two empty armies, which only a stored world can hold
        return ((level.toLong() * size + otherLevel.toLong() * otherSize) / units).toInt()
    }

    private const val ARMY_NOT_OWNED = "army not found or not owned"
    private const val TOO_MANY_UNITS = "too many units"

    /** An army's size is an Int: past that it would turn negative, and be culled as lost. */
    private fun fitsOneArmy(a: IntArray, b: IntArray): Boolean =
        Composition.size(a).toLong() + Composition.size(b) <= Int.MAX_VALUE

    private fun reject(r: TickReport, order: Order, orderType: String, reason: String) {
        r.empire(order.empireId).notes.add("$orderType: $reason")
        r.empire(order.empireId).events += ReportEvent.OrderRejected(orderType, reason)
    }

    private fun applyDisbandArmy(s: WorldState, order: DisbandArmy, r: TickReport) {
        val army = s.armies.firstOrNull { it.id == order.armyId }
        if (army == null || army.empireId != order.empireId) {
            r.empire(order.empireId).notes.add("disband army: not found or not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("disband_army", "not found or not owned")
            return
        }
        s.armies.remove(army)
        r.empire(order.empireId).events += ReportEvent.OrderApplied(
            "disband_army", strength = army.size, hex = army.hex, forceId = army.id,
            counts = army.counts.toList()
        )
        // A disband is a force lost too — the story tells it differently from a battle death,
        // which is exactly why ForceLost carries a cause rather than being one flat type.
        r.empire(order.empireId).events += ReportEvent.ForceLost(
            ForceKind.ARMY, army.id, army.hex, cause = "disband"
        )
    }

    private fun applyDisbandGarrison(s: WorldState, order: DisbandGarrison, r: TickReport) {
        val garrison = s.garrisons.firstOrNull { it.id == order.garrisonId }
        if (garrison == null || garrison.empireId != order.empireId) {
            r.empire(order.empireId).notes.add("disband garrison: not found or not owned")
            r.empire(order.empireId).events += ReportEvent.OrderRejected("disband_garrison", "not found or not owned")
            return
        }
        s.garrisons.remove(garrison)
        r.empire(order.empireId).events += ReportEvent.OrderApplied(
            "disband_garrison", strength = garrison.strength, hex = garrison.hex, forceId = garrison.id
        )
        r.empire(order.empireId).events += ReportEvent.ForceLost(
            ForceKind.GARRISON, garrison.id, garrison.hex, cause = "disband"
        )
    }

    private fun checkInvariants(s: WorldState) {
        val liveEmpireIds = s.empires.mapTo(HashSet()) { it.id }

        for (h in 0 until s.size) {
            val owner = s.owner[h]
            val control = s.control[h].toInt() and 0xFF

            check((control > 0) == (owner != 0)) {
                "invariant violated at hex $h: control=$control owner=$owner (control>0 must imply owner!=0 and vice versa)"
            }
            check(owner == 0 || owner in liveEmpireIds) {
                "invariant violated at hex $h: owner=$owner is not 0 and not a known empire id"
            }
            if (s.terrain[h].toInt() == Terrain.WATER) {
                val hasArmy = s.armies.any { it.hex == h }
                val hasGarrison = s.garrisons.any { it.hex == h }
                check(!hasArmy && !hasGarrison) {
                    "invariant violated at hex $h: entity present on WATER terrain"
                }
            }
        }

        for (army in s.armies) {
            check(army.counts.all { it >= 0 } && army.size >= 1) {
                "invariant violated for army ${army.id}: counts=${army.counts.toList()} (none may be negative, and an army has at least one unit)"
            }
        }

        for (empire in s.empires) {
            check(empire.treasury >= 0) {
                "invariant violated for empire ${empire.id}: treasury=${empire.treasury} < 0"
            }
        }
    }
}
