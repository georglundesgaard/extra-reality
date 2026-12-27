package er.sim.pass

import er.sim.*

object CapturePass {
    fun run(s: WorldState, t: Tuning, r: TickReport) {
        // Step 1: Remove all armies of size 0 and garrisons of strength 0 (all empires). Bankruptcy
        // (IncomePass) can shrink a garrison to 0 without removing it; a strength-0 garrison would
        // otherwise linger as a supply anchor (SupplyDecayPass) and still emit pressure 1
        // (EmissionPass coerces strength up to a minimum of 1), so it must be culled here too.
        // Reported before removal so the event can name where the force stood. Cause is
        // "bankruptcy" rather than "battle": anything killed in a fight was already culled by
        // BattlePass and any army that starved by ArmySupplyPass, so whatever is still at zero here
        // was emptied by IncomePass.
        for (army in s.armies) {
            if (army.size > 0) continue
            r.empire(army.empireId).events +=
                ReportEvent.ForceLost(ForceKind.ARMY, army.id, army.hex, cause = "bankruptcy")
        }
        for (garrison in s.garrisons) {
            if (garrison.strength > 0) continue
            r.empire(garrison.empireId).events +=
                ReportEvent.ForceLost(ForceKind.GARRISON, garrison.id, garrison.hex, cause = "bankruptcy")
        }
        s.armies.removeAll { it.size <= 0 }
        s.garrisons.removeAll { it.strength <= 0 }

        // Step 2: Check each living empire for elimination
        for (empire in s.empires) {
            if (empire.eliminated) continue

            val empireId = empire.id
            val capitalHex = empire.capitalHex
            val capitalOwner = s.owner[capitalHex]

            // Empire is eliminated if:
            // - Its capital is NOT owned by it (capitalOwner != empireId)
            // - AND it has no armies left
            if (capitalOwner != empireId) {
                val hasArmies = s.armies.any { it.empireId == empireId }
                if (!hasArmies) {
                    // Eliminate the empire
                    empire.eliminated = true

                    // Remove all garrisons of this empire
                    s.garrisons.removeAll { it.empireId == empireId }

                    // Revert all hexes to neutral
                    var hexesLost = 0
                    for (hex in 0 until s.size) {
                        if (s.owner[hex] == empireId) {
                            s.owner[hex] = 0
                            s.control[hex] = 0
                            r.touch(hex, s.width)
                            hexesLost++
                        }
                    }

                    // Add report. No notes entry (#365): the typed EmpireEliminated event below
                    // carries the fact, and the notes tail is the client's catch-all for what NO
                    // typed event covers — a bare "eliminated" leaked a developer string beside
                    // the one line in the game that most wants to read well.
                    val empireReport = r.empire(empireId)
                    empireReport.hexesLost += hexesLost

                    // Everyone still standing hears about it — an empire leaving the war is the
                    // whole map's news, not just its own — and so does the empire itself.
                    val event = ReportEvent.EmpireEliminated(empireId)
                    empireReport.events += event
                    for (other in s.empires) {
                        if (other.id != empireId && !other.eliminated) r.empire(other.id).events += event
                    }
                }
            }
        }
    }
}
