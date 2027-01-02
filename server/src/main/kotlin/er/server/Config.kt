package er.server

import com.typesafe.config.Config
import com.typesafe.config.ConfigFactory
import er.sim.Tuning
import er.sim.UnitType
import er.sim.UnitTypes
import kotlin.math.floor

/**
 * What this process was built from (issue #636). Every field can be empty: Railway injects
 * `RAILWAY_GIT_*` into a GitHub-connected service, and a local `./gradlew run` has none of them.
 * The CLIENT decides what to display from this — see client/src/version.ts; the server's job is
 * only to report the facts it was given.
 */
data class BuildInfo(
    val commit: String = "",
    val branch: String = "",
    val environment: String = "",
)

data class AppConfig(
    val dbUrl: String,
    val dbUser: String,
    val dbPassword: String,
    val tickMinutes: Int,
    val worldSeed: Long,
    val worldWidth: Int,
    val worldHeight: Int,
    val sessionSecret: String,
    val cookieSecure: Boolean,
    val port: Int,
    /**
     * Dev-only account seeding (see [er.server.parseSeedTestUsers]): `user:pass:Empire` triples
     * separated by commas, seeded at `serve` startup if missing. Empty by default — production
     * deployments simply never set `ER_SEED_TEST_USERS`, so nothing is ever auto-created there.
     */
    val seedTestUsers: String,
    val tuning: Tuning,
    /** VAPID keys for web push (`ER_VAPID_PUBLIC_KEY` / `ER_VAPID_PRIVATE_KEY` /
     *  `ER_VAPID_SUBJECT`, a mailto:). All-empty (the default) means push is DISABLED and
     *  everything else is unaffected — the dev default. */
    val vapidPublicKey: String = "",
    val vapidPrivateKey: String = "",
    val vapidSubject: String = "",
    /** Bearer token for the /admin surface (`er.admin.token` / `ER_ADMIN_TOKEN`). Empty (the
     *  default) means the admin routes are NOT MOUNTED at all — fail closed: no token, no
     *  surface, 404s indistinguishable from any unknown path. */
    val adminToken: String = "",
    /** Deployment environment: `"dev"` (the default) or `"production"`. Read from `er.env` /
     *  `ER_ENV`; [preflight] refuses to boot a production process carrying dev-only settings.
     *  Last, and defaulted, so existing constructors (tests included) stay valid — the HOCON
     *  default matches. */
    val env: String = "dev",
    /** What this process was built from (#636). Defaulted and last, so every existing
     *  constructor — tests included — stays valid. */
    val build: BuildInfo = BuildInfo(),
)

/**
 * The whole config, from HOCON plus its `${?ENV}` substitutions.
 *
 * `config` is a parameter with the production default rather than a hardcoded `ConfigFactory.load()`
 * so a test can feed it a document and assert THIS mapping — the mapping is where a key typo
 * lives, and a test that parses its own string tests typesafe-config instead (#636).
 */
fun loadConfig(config: Config = ConfigFactory.load()): AppConfig {
    return AppConfig(
        env = config.getString("er.env"),
        dbUrl = config.getString("er.db.url"),
        dbUser = config.getString("er.db.user"),
        dbPassword = config.getString("er.db.password"),
        tickMinutes = config.getInt("er.tick.minutes"),
        worldSeed = config.getLong("er.world.seed"),
        worldWidth = config.getInt("er.world.width"),
        worldHeight = config.getInt("er.world.height"),
        sessionSecret = config.getString("er.session.secret"),
        cookieSecure = config.getBoolean("er.cookie.secure"),
        port = config.getInt("er.port"),
        seedTestUsers = config.getString("er.seed.testUsers"),
        tuning = loadTuning(config),
        adminToken = config.getString("er.admin.token"),
        vapidPublicKey = config.getString("er.vapid.publicKey"),
        vapidPrivateKey = config.getString("er.vapid.privateKey"),
        vapidSubject = config.getString("er.vapid.subject"),
        build = BuildInfo(
            commit = config.getString("er.build.commit"),
            branch = config.getString("er.build.branch"),
            environment = config.getString("er.build.environment"),
        ),
    )
}

/**
 * Builds a [Tuning] from `er.tuning.*` HOCON overrides, falling back to the
 * [Tuning] default for any field whose key is absent. Mechanical: one line
 * per field, same pattern throughout.
 *
 * The unit type table is read from `er.tuning.unitTypes.<name>.<field>`. Four keys are older than
 * the table and still set infantry's row, so a deployment that overrides one keeps the world it
 * has; the table's own key wins where both are given.
 *
 * Every value is a whole number. `getInt` and `getIntList` cut a fraction off without a word, so each
 * value is looked at as it was written first, and one with a fraction stops the start, naming its key.
 */
private fun loadTuning(config: Config): Tuning {
    val d = Tuning()

    fun path(name: String) = "er.tuning.$name"
    fun requireWhole(name: String, value: Number) =
        require(floor(value.toDouble()) == value.toDouble()) { "${path(name)} is $value, not a whole number" }
    fun int(name: String, default: Int): Int {
        if (!config.hasPath(path(name))) return default
        requireWhole(name, config.getNumber(path(name)))
        return config.getInt(path(name))
    }
    fun intArray(name: String, default: IntArray): IntArray {
        if (!config.hasPath(path(name))) return default
        config.getNumberList(path(name)).forEach { requireWhole(name, it) }
        return config.getIntList(path(name)).map { it.toInt() }.toIntArray()
    }

    fun unitType(type: UnitType): UnitType {
        fun field(name: String, default: Int) = int("unitTypes.${type.name}.$name", default)
        return type.copy(
            movePoints = field("movePoints", type.movePoints),
            battleVsArmies = field("battleVsArmies", type.battleVsArmies),
            battleVsGarrisons = field("battleVsGarrisons", type.battleVsGarrisons),
            reach = field("reach", type.reach),
            maxRadius = field("maxRadius", type.maxRadius),
            pressure = field("pressure", type.pressure),
            cost = field("cost", type.cost),
            upkeep = field("upkeep", type.upkeep),
        )
    }

    val beforeUnitTypeKeys = d.withUnitType(UnitTypes.INFANTRY) {
        it.copy(
            movePoints = int("armyMovePointsPerTick", it.movePoints),
            maxRadius = int("emissionRadiusMax", it.maxRadius),
            cost = int("armyCostPerStrength", it.cost),
            upkeep = int("armyUpkeepPerStrength", it.upkeep),
        )
    }

    return Tuning(
        terrainIncome = intArray("terrainIncome", d.terrainIncome),
        terrainMoveCost = intArray("terrainMoveCost", d.terrainMoveCost),
        unitTypes = beforeUnitTypeKeys.unitTypes.map(::unitType),
        splitMinUnits = int("splitMinUnits", d.splitMinUnits),
        emissionRadiusBase = int("emissionRadiusBase", d.emissionRadiusBase),
        emissionRadiusMax = int("emissionRadiusMax", d.emissionRadiusMax),
        emissionStrengthDivisor = int("emissionStrengthDivisor", d.emissionStrengthDivisor),
        frontNeighborhoodRadius = int("frontNeighborhoodRadius", d.frontNeighborhoodRadius),
        frontNoiseAmplitude = int("frontNoiseAmplitude", d.frontNoiseAmplitude),
        supplyReach = int("supplyReach", d.supplyReach),
        stockMax = int("stockMax", d.stockMax),
        stockRefillPerTick = int("stockRefillPerTick", d.stockRefillPerTick),
        starvationShrinkDivisor = int("starvationShrinkDivisor", d.starvationShrinkDivisor),
        supplyFreeRadius = int("supplyFreeRadius", d.supplyFreeRadius),
        decayPerTick = int("decayPerTick", d.decayPerTick),
        garrisonUpkeepPerStrength = int("garrisonUpkeepPerStrength", d.garrisonUpkeepPerStrength),
        garrisonCostPerStrength = int("garrisonCostPerStrength", d.garrisonCostPerStrength),
        incomeDivisor = int("incomeDivisor", d.incomeDivisor),
        starterTreasury = int("starterTreasury", d.starterTreasury),
        starterArmyStrength = int("starterArmyStrength", d.starterArmyStrength),
        spawnBlanketRadius = int("spawnBlanketRadius", d.spawnBlanketRadius),
        // Round 7: ridge shape. Densities are per 10,000 land hexes because this helper is
        // integer-only — the spec's "0.6 per thousand" is 6 here, same number, named units.
        ridgesPer10kLand = int("ridgesPer10kLand", d.ridgesPer10kLand),
        ridgeLength = int("ridgeLength", d.ridgeLength),
        passSpacing = int("passSpacing", d.passSpacing),
        citiesPer10kLand = int("citiesPer10kLand", d.citiesPer10kLand),
        citySpacing = int("citySpacing", d.citySpacing),
        cityIncome = int("cityIncome", d.cityIncome),
        riversPer10kLand = int("riversPer10kLand", d.riversPer10kLand),
        riverMinLength = int("riverMinLength", d.riverMinLength),
        bridgeSpacing = int("bridgeSpacing", d.bridgeSpacing),
    )
}
