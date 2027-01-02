package er.server

import com.typesafe.config.ConfigFactory
import er.sim.Tuning
import er.sim.UnitType
import er.sim.UnitTypes
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class ConfigTest {
    @Test fun `defaults load from application conf`() {
        val cfg = loadConfig()
        assertEquals(1200, cfg.worldWidth)
        assertEquals(840, cfg.worldHeight)
        assertEquals(180, cfg.tickMinutes)   // 3 hours
    }

    @Test fun `session cookie is not Secure by default, for local dev and tests over plain HTTP`() {
        assertEquals(false, loadConfig().cookieSecure)
    }

    /**
     * #636: what is running has to be readable from the running thing. Railway injects
     * RAILWAY_GIT_* into a GitHub-connected service; a local run has none of them, and an absent
     * one must read as empty rather than throw — a process that refuses to boot because it does
     * not know its own commit would be a worse outcome than not knowing.
     */
    @Test fun `build info is empty by default rather than absent or throwing`() {
        val build = loadConfig().build
        assertEquals("", build.commit)
        assertEquals("", build.branch)
        assertEquals("", build.environment)
    }

    @Test fun `build info reads the three Railway variables into the right fields`() {
        val config = com.typesafe.config.ConfigFactory.parseString(
            """
            er.build.commit = "6728898abcdef"
            er.build.branch = "r6-task-636-deployed-version"
            er.build.environment = "production"
            """.trimIndent()
        ).withFallback(com.typesafe.config.ConfigFactory.load())

        val build = loadConfig(config).build
        assertEquals("6728898abcdef", build.commit)
        assertEquals("r6-task-636-deployed-version", build.branch)
        assertEquals("production", build.environment)
    }

    // --- Round 11 Task 2: the unit type table -----------------------------------------------

    /** The tuning a deployment gets that sets [keys], one `key = value` a line, under `er.tuning`. */
    private fun tuningWith(vararg keys: String): Tuning = loadConfig(
        ConfigFactory.parseString(keys.joinToString("\n") { "er.tuning.$it" }).withFallback(ConfigFactory.load())
    ).tuning

    @Test fun `with no overrides the tuning is the default one`() {
        assertEquals(UnitTypes.DEFAULTS, loadConfig().tuning.unitTypes)
        assertEquals(Tuning().emissionRadiusMax, loadConfig().tuning.emissionRadiusMax)
        assertEquals(10, loadConfig().tuning.splitMinUnits)
    }

    @Test fun `every number in the unit type table has its own key`() {
        val fields = listOf(
            "movePoints", "battleVsArmies", "battleVsGarrisons", "reach", "maxRadius", "pressure", "cost", "upkeep",
        )
        val keys = UnitTypes.NAMES.flatMapIndexed { id, name ->
            fields.mapIndexed { i, field -> "unitTypes.$name.$field = ${100 * (id + 1) + i}" }
        }
        assertEquals(24, keys.size)
        assertEquals(
            listOf(
                UnitType(0, "infantry", 100, 101, 102, 103, 104, 105, 106, 107),
                UnitType(1, "cavalry", 200, 201, 202, 203, 204, 205, 206, 207),
                UnitType(2, "siege", 300, 301, 302, 303, 304, 305, 306, 307),
            ),
            tuningWith(*keys.toTypedArray()).unitTypes,
        )
    }

    @Test fun `one key reaches one type`() {
        assertEquals(
            Tuning().withUnitType(UnitTypes.CAVALRY) { it.copy(movePoints = 60) }.unitTypes,
            tuningWith("unitTypes.cavalry.movePoints = 60").unitTypes,
        )
    }

    @Test fun `the keys from before unit types still set infantry's row`() {
        assertEquals(
            Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(movePoints = 8, cost = 7, upkeep = 6) }.unitTypes,
            tuningWith("armyMovePointsPerTick = 8", "armyCostPerStrength = 7", "armyUpkeepPerStrength = 6").unitTypes,
        )
    }

    @Test fun `the old radius key sets the garrison's cap and infantry's`() {
        val tuning = tuningWith("emissionRadiusMax = 12")
        assertEquals(12, tuning.emissionRadiusMax)
        assertEquals(
            Tuning().withUnitType(UnitTypes.INFANTRY) { it.copy(maxRadius = 12) }.unitTypes, tuning.unitTypes,
        )
    }

    @Test fun `a unit type key wins over the old key for the same number`() {
        val infantry = tuningWith(
            "armyMovePointsPerTick = 8", "unitTypes.infantry.movePoints = 18",
            "armyCostPerStrength = 7", "unitTypes.infantry.cost = 9",
            "armyUpkeepPerStrength = 6", "unitTypes.infantry.upkeep = 16",
            "emissionRadiusMax = 12", "unitTypes.infantry.maxRadius = 13",
        ).unitTypes[UnitTypes.INFANTRY]
        assertEquals(listOf(18, 9, 16, 13), infantry.run { listOf(movePoints, cost, upkeep, maxRadius) })
    }

    @Test fun `the smallest half of a split is read from config`() {
        assertEquals(4, tuningWith("splitMinUnits = 4").splitMinUnits)
    }

    // --- Round 12 Task 1: an army's supplies --------------------------------------------------

    @Test fun `with no overrides the supply values are the design's`() {
        assertEquals(
            listOf(8, 16, 4, 10),
            loadConfig().tuning.run { listOf(supplyReach, stockMax, stockRefillPerTick, starvationShrinkDivisor) },
        )
    }

    @Test fun `each supply key moves its own field and no other`() {
        val expected = mapOf(
            "supplyReach = 3" to Tuning(supplyReach = 3),
            "stockMax = 24" to Tuning(stockMax = 24),
            "stockRefillPerTick = 2" to Tuning(stockRefillPerTick = 2),
            "starvationShrinkDivisor = 5" to Tuning(starvationShrinkDivisor = 5),
        )
        // As text, which spells out every field: two Tunings are never equal, since each has arrays of its own.
        for ((key, tuning) in expected) assertEquals(tuning.toString(), tuningWith(key).toString(), key)
    }

    // --- Round 13 Task 8: tuning the sim cannot use ------------------------------------------

    @Test fun `a tuning value that is not a whole number is refused, and named`() {
        for (key in listOf("stockMax = 1.5", "splitMinUnits = 9.99", "unitTypes.cavalry.cost = 7.5", "terrainIncome = [1, 2.5, 3, 4, 5]")) {
            val e = assertFailsWith<IllegalArgumentException>(key) { tuningWith(key) }
            assertTrue("er.tuning.${key.substringBefore(" =")}" in e.message!! && "not a whole number" in e.message!!, e.message)
        }
        assertEquals(2, tuningWith("stockMax = 2.0").stockMax)
        assertEquals(24, tuningWith("stockMax = 24").stockMax)
    }

    @Test fun `a least half below one is refused when the config is loaded`() {
        assertFailsWith<IllegalArgumentException> { tuningWith("splitMinUnits = 0") }
    }
}
