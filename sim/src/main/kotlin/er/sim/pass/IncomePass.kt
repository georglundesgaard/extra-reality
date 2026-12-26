package er.sim.pass

import er.sim.*

object IncomePass {
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        // Accumulator for per-empire income (indexed by empire ID, so sized by the largest)
        val incomePerEmpire = IntArray((s.empires.maxOfOrNull { it.id } ?: 0) + 1)

        // Single pass over all hexes to accumulate terrain income per empire
        for (i in 0 until s.size) {
            val ownerId = s.owner[i]
            if (ownerId > 0) {
                val terrainId = s.terrain[i].toInt()
                incomePerEmpire[ownerId] += t.terrainIncome[terrainId]
            }
        }

        // Cities pay their owner on top of the ground they stand on (round-7 spec §2 Economy):
        // about the yield of 330 plains hexes at the default, so one city roughly doubles a fresh
        // empire's economy. Gated on `discovered`, not merely on ownership — an owned city is
        // discovered by rule (b), but reading the flag is what keeps this pass's answer
        // independent of where DiscoveryPass sits in the order.
        for (city in s.cities) {
            if (!city.discovered) continue
            val ownerId = s.owner[city.hex]
            if (ownerId > 0) incomePerEmpire[ownerId] += t.cityIncome
        }

        // Process each empire
        for (empire in s.empires) {
            if (empire.eliminated) continue

            val empireId = empire.id
            val incomeReport = r.empire(empireId)

            // Calculate income
            val income = incomePerEmpire[empireId] / t.incomeDivisor
            incomeReport.income = income

            // Calculate upkeep
            var upkeep = 0
            for (army in s.armies) {
                if (army.empireId == empireId) {
                    // Ceiling division: any positive-strength force pays >= 1 upkeep whenever the
                    // rate is positive. Plain integer division let strength < 100 forces (e.g. the
                    // UI's 50-strength garrison) escape upkeep entirely.
                    upkeep += (army.strength * t.armyUpkeepPerStrength + 99) / 100
                }
            }
            for (garrison in s.garrisons) {
                if (garrison.empireId == empireId) {
                    upkeep += (garrison.strength * t.garrisonUpkeepPerStrength + 99) / 100
                }
            }
            incomeReport.upkeep = upkeep

            // Update treasury
            val newTreasury = empire.treasury + income - upkeep
            val bankrupt = newTreasury < 0
            if (bankrupt) {
                // Bankrupt: clamp to 0 and shrink forces by 1/bankruptcyShrinkDivisor
                empire.treasury = 0
                incomeReport.notes.add("forces underpaid")

                // Shrink armies
                for (army in s.armies) {
                    if (army.empireId == empireId) {
                        val lost = minOf(army.strength, maxOf(1, army.strength / t.bankruptcyShrinkDivisor))
                        army.strength -= lost
                    }
                }

                // Shrink garrisons
                for (garrison in s.garrisons) {
                    if (garrison.empireId == empireId) {
                        val lost = minOf(garrison.strength, maxOf(1, garrison.strength / t.bankruptcyShrinkDivisor))
                        garrison.strength -= lost
                    }
                }
            } else {
                empire.treasury = newTreasury
            }

            // Emitted after the branch so treasuryAfter is the settled number, and `bankrupt`
            // reports whether the shrink actually ran rather than re-deriving the condition.
            incomeReport.events += ReportEvent.Economy(
                income = income,
                upkeep = upkeep,
                treasuryAfter = empire.treasury,
                bankrupt = bankrupt
            )
        }
    }
}
