package er.server

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.LoggerContext
import ch.qos.logback.classic.joran.JoranConfigurator
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/**
 * Round-6 Task 484: the shipped logging config, asserted as a file rather than as whatever the
 * running JVM happens to have. Without a `logback.xml` on the classpath logback defaults the
 * root logger to DEBUG, which on production meant `railway logs` was nothing but
 * `HikariPool-1 - keepalive: connection … is alive` — tick completions, admin audit lines and
 * boot output all buried, and the retention window filled with noise.
 *
 * The config is loaded into a THROWAWAY [LoggerContext], not read off the live one: other tests
 * attach appenders to real loggers, and a future one could set a level, which would make an
 * assertion against the live context pass or fail for reasons that have nothing to do with what
 * the Dockerfile deploys.
 */
class LoggingConfigTest {
    private fun shippedConfig(): LoggerContext {
        val url = assertNotNull(
            javaClass.classLoader.getResource("logback.xml"),
            "the server must ship a logback.xml — without one logback defaults the root to DEBUG",
        )
        val ctx = LoggerContext()
        JoranConfigurator().apply { context = ctx }.doConfigure(url)
        return ctx
    }

    @Test fun `the shipped config pins the root logger to INFO`() {
        assertEquals(Level.INFO, shippedConfig().getLogger(Logger.ROOT_LOGGER_NAME).level)
    }

    @Test fun `Hikari is pinned to WARN so keepalive chatter can never reach the log`() {
        // The keepalive and housekeeper lines are DEBUG-only by design, so INFO would already
        // silence them — WARN is the deliberate margin: pool logging is only interesting when
        // something is wrong with the pool.
        assertEquals(Level.WARN, shippedConfig().getLogger("com.zaxxer.hikari").level)
    }

    @Test fun `the app's own loggers stay at INFO — they are the signal`() {
        // er.* logs nothing below INFO (one line per tick, the admin audit lines, warnings and
        // errors), so this pins the level that keeps all of it visible.
        assertEquals(Level.INFO, shippedConfig().getLogger("er").effectiveLevel)
    }
}
