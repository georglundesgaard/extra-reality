package er.server

import kotlin.test.Test
import kotlin.test.assertEquals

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
}
