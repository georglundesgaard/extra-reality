package er.sim

sealed class Order { abstract val empireId: Int }
data class MoveArmy(override val empireId: Int, val armyId: Int, val path: List<Int>) : Order()
data class RecruitArmy(override val empireId: Int, val strength: Int) : Order()
data class ReinforceArmy(override val empireId: Int, val armyId: Int, val amount: Int) : Order()
data class BuildGarrison(override val empireId: Int, val hex: Int, val strength: Int) : Order()
data class DisbandArmy(override val empireId: Int, val armyId: Int) : Order()
data class DisbandGarrison(override val empireId: Int, val garrisonId: Int) : Order()
