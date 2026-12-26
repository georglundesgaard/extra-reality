package er.server

import er.sim.Tuning

object TestDb {
    val container = org.testcontainers.containers.PostgreSQLContainer("postgres:16-alpine").also { it.start() }

    /**
     * One Hikari pool shared by every test class that wants a plain connection to the shared
     * container. Each `Db.connect(...)` call builds its OWN pool of 10 eager connections, so a
     * suite where every test class connects for itself scales its connection count with the
     * number of test classes and eventually trips Postgres's `max_connections` ("sorry, too many
     * clients already") — which is a property of how many test classes exist, not of what any of
     * them does. Prefer this over calling `Db.connect(config())` in a new test class.
     */
    val dataSource: javax.sql.DataSource by lazy { Db.connect(config()) }
    fun config() = AppConfig(container.jdbcUrl, container.username, container.password,
        tickMinutes = 1, worldSeed = 42L, worldWidth = 200, worldHeight = 140,
        sessionSecret = "test-secret-test-secret-test-1234", cookieSecure = false,
        port = 0, seedTestUsers = "", tuning = Tuning())
}
