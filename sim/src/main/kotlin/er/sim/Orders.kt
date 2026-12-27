package er.sim

sealed class Order { abstract val empireId: Int }
data class MoveArmy(override val empireId: Int, val armyId: Int, val path: List<Int>) : Order()

/** [counts] is by unit type id, as in every order that has one; a short list means zero for the types it leaves out. */
data class RecruitArmy(override val empireId: Int, val counts: List<Int>) : Order() {
    /** That many infantry. */
    constructor(empireId: Int, strength: Int) : this(empireId, UnitTypes.counts(infantry = strength).toList())
}

data class ReinforceArmy(override val empireId: Int, val armyId: Int, val counts: List<Int>) : Order() {
    /** That many infantry. */
    constructor(empireId: Int, armyId: Int, amount: Int) :
        this(empireId, armyId, UnitTypes.counts(infantry = amount).toList())
}

/** Detaches [counts] from an army as a new one on the same hex, which marches [path] this tick if it has one. */
data class SplitArmy(override val empireId: Int, val armyId: Int, val counts: List<Int>,
                     val path: List<Int> = emptyList()) : Order()

/** [armyId] joins [intoArmyId], on the same hex, and ceases to exist. */
data class MergeArmies(override val empireId: Int, val armyId: Int, val intoArmyId: Int) : Order()

data class BuildGarrison(override val empireId: Int, val hex: Int, val strength: Int) : Order()
data class DisbandArmy(override val empireId: Int, val armyId: Int) : Order()
data class DisbandGarrison(override val empireId: Int, val garrisonId: Int) : Order()
