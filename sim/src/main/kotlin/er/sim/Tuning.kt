package er.sim

data class Tuning(
    val terrainIncome: IntArray = intArrayOf(0, 3, 2, 2, 1),      // per terrain id
    /**
     * Cost of entering a hex of each terrain; -1 = impassable.
     *
     * Mountains joined water as impassable in round 7: a range is a wall an army goes AROUND or
     * through a pass, which is what gives a front somewhere to be. Only movement is affected —
     * emission, fronts, supply decay and income still filter on WATER alone, because ranges are
     * walls for armies, not for control.
     */
    val terrainMoveCost: IntArray = intArrayOf(-1, 1, 2, 2, -1),
    /** What each unit type is, by id: an army's pace, fighting, reach, pressure, cost and upkeep. */
    val unitTypes: List<UnitType> = UnitTypes.DEFAULTS,
    val splitMinUnits: Int = 10,             // the fewest units either half of a split may hold
    val emissionRadiusBase: Int = 8,
    val emissionRadiusMax: Int = 15,         // a garrison's cap; an army's is its types' maxRadius
    val emissionStrengthDivisor: Int = 50,   // radius = base + (an army's reach or a garrison's strength)/divisor, capped
    val frontNeighborhoodRadius: Int = 3,
    val frontNoiseAmplitude: Int = 2,
    val frontCollapseDeficitDivisor: Int = 16,  // front collapse = (enemy - friendly) / divisor, min 1
    val battleContactRadius: Int = 3,        // forces this close to a trespassing enemy fight
    val attritionDivisor: Int = 10,          // per-tick loss = enemy effective strength / divisor
    val garrisonDefenseFactor: Int = 150,    // % — dug-in garrisons punch above their weight
    val homeGroundFactor: Int = 125,         // % — majority-own disc, same test as trespass
    val terrainBattleFactor: IntArray = IntArray(Terrain.COUNT) { 100 },  // % per terrain id
    // The next four are the ARMY's supply rule, not the land's, which is the pair after them.
    val supplyReach: Int = 8,                // army's rule: hexes from connected land at which an army is still supplied
    val stockMax: Int = 16,                  // army's rule: ticks a full stock lasts an army that is cut off
    val stockRefillPerTick: Int = 4,         // army's rule: ticks of stock an army regains per connected tick
    val starvationShrinkDivisor: Int = 10,   // army's rule: units lost per tick with no stock = size / divisor, min 1
    val supplyFreeRadius: Int = 40,          // hexes from anchor with zero decay
    val decayPerTick: Int = 3,               // control lost per tick beyond supply
    val garrisonUpkeepPerStrength: Int = 1,  // per 100 strength, per tick
    val garrisonCostPerStrength: Int = 8,
    val incomeDivisor: Int = 100,            // treasury gain = hexIncomeSum / divisor
    val bankruptcyShrinkDivisor: Int = 10,   // bankrupt upkeep loss = strength / divisor, min 1
    val starterTreasury: Int = 5000,
    val starterArmyStrength: Int = 100,
    val spawnBlanketRadius: Int = 30,
    /**
     * Ridge density, in ridges per 10,000 LAND hexes (round-7 spec §1: "0.6 per thousand").
     *
     * Per ten thousand rather than per thousand because Config.loadTuning has only an `int(...)`
     * helper — a named deviation from the spec's units, same number.
     */
    val ridgesPer10kLand: Int = 6,
    /** How many steps a single ridge walks before it stops (round-7 spec §1). */
    val ridgeLength: Int = 45,
    /** At most this many steps of ridge between one pass and the next — the wall always has a door. */
    val passSpacing: Int = 12,
    /**
     * City density, in cities per 10,000 LAND hexes (round-7 spec §2: "per thousand land hexes").
     *
     * Per ten thousand for the same reason ridgesPer10kLand is: Config.loadTuning has only an
     * `int(...)` helper, so a fractional per-thousand rate would have to round to nothing.
     */
    val citiesPer10kLand: Int = 12,
    /**
     * The smallest gap between two cities, AND the smallest gap from a city to the coast
     * (round-7 spec §2). One number for both because both express the same intent: cities are
     * found by pushing inland, not by walking the shore, and two of them within a march of each
     * other would be one prize, not two.
     */
    val citySpacing: Int = 18,
    /**
     * What a held, discovered city adds to its owner's income sum each tick (round-7 spec §2).
     *
     * 1000 through the default `incomeDivisor` of 100 is 10 treasury a tick — about the yield of
     * 330 plains hexes, so one city roughly doubles a fresh empire's economy at dev's radius-15
     * blanket and is a meaningful but not dominant bonus at the radius-30 default. This is the
     * knob if that reads wrong in play.
     */
    val cityIncome: Int = 1000,
    /**
     * River density, in rivers per 10,000 LAND hexes (round-8 spec §3: "0.8 per thousand"), and
     * the two numbers that decide what a river IS: shorter than [riverMinLength] edges it is a
     * stream nobody has to plan around, and a wall with no door within [bridgeSpacing] edges
     * would split the map rather than shape it.
     */
    val riversPer10kLand: Int = 8,
    val riverMinLength: Int = 15,
    val bridgeSpacing: Int = 10,
    /** The smallest connected landmass a capital may spawn on (issue #394): World 2 placed a
     *  respawn on a 73-hex island it could never leave — a game it could not play, lose, or
     *  escape. The default is the blanket's own disc area (3r²+3r+1): an empire whose entire
     *  reachable world cannot even fit its starting blanket has already lost. */
    val minSpawnLandmassHexes: Int = 3 * spawnBlanketRadius * spawnBlanketRadius + 3 * spawnBlanketRadius + 1,
) {
    init {
        require(unitTypes.size == UnitTypes.COUNT) {
            "the unit type table has ${unitTypes.size} rows, not one for each of the ${UnitTypes.COUNT} types"
        }
        unitTypes.forEachIndexed { id, type ->
            require(type.id == id && type.name == UnitTypes.NAMES[id]) {
                "row $id of the unit type table is ${type.id} ${type.name}, not $id ${UnitTypes.NAMES[id]}"
            }
        }
        require(splitMinUnits >= 1) { "splitMinUnits is $splitMinUnits, below 1" }
        require(supplyReach >= 0) { "supplyReach is $supplyReach, below 0" }
        require(stockMax >= 0) { "stockMax is $stockMax, below 0" }
        require(stockRefillPerTick >= 0) { "stockRefillPerTick is $stockRefillPerTick, below 0" }
        require(starvationShrinkDivisor >= 1) { "starvationShrinkDivisor is $starvationShrinkDivisor, below 1" }
    }

    /** This tuning with one row of the unit type table changed. */
    fun withUnitType(id: Int, change: (UnitType) -> UnitType): Tuning =
        copy(unitTypes = unitTypes.map { if (it.id == id) change(it) else it })
}
