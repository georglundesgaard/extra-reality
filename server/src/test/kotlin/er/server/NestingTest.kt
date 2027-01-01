package er.server

import kotlin.test.*

class NestingTest {
    private fun deep(levels: Int) = "[".repeat(levels) + "]".repeat(levels)

    @Test fun `depth is counted in brackets, and the limit itself is allowed`() {
        assertEquals(false, nestingDeeperThan(deep(32), 32))
        assertEquals(true, nestingDeeperThan(deep(33), 32))
        assertEquals(true, nestingDeeperThan("""[{"a":{"b":[1]}}]""", 3))
        assertEquals(false, nestingDeeperThan("""[{"a":{"b":[1]}}]""", 4))
        assertEquals(false, nestingDeeperThan("[" + "[],".repeat(10_000) + "[]]", 2))   // wide is not deep
    }

    @Test fun `a bracket inside a string is not nesting`() {
        assertEquals(false, nestingDeeperThan("""[{"name":"[[[[[[{{{{"}]""", 2))
        assertEquals(false, nestingDeeperThan("""[{"name":"a\"[[[[[[","other":"\\"}]""", 2))
        assertEquals(true, nestingDeeperThan("""[{"name":"\\","x":[[1]]}]""", 2))       // the string ended at the second quote
    }

    @Test fun `text that is not JSON is measured, not judged`() {
        assertEquals(false, nestingDeeperThan("]]]]", 1))
        assertEquals(true, nestingDeeperThan("[[[", 2))
        assertEquals(false, nestingDeeperThan("", 0))
    }

    /** A close that matches nothing must not pay for the levels that come after it. */
    @Test fun `a close with nothing open closes nothing`() {
        assertEquals(true, nestingDeeperThan("]]]][[[", 2))
        assertEquals(false, nestingDeeperThan("}}}}{[", 2))
    }

    @Test fun `a hundred thousand levels are measured without a deep stack`() {
        assertEquals(true, nestingDeeperThan(deep(100_000), 32))
    }
}
