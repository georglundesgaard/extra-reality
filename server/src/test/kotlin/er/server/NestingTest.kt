package er.server

import kotlinx.serialization.SerializationException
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

    // The two below were added after the review of #72 (design 6.2 as amended).

    @Test fun `a closed array with a value directly after it is still open to the decoder, and is counted so`() {
        assertEquals(false, nestingDeeperThan("[" + "[1]".repeat(20), 32))
        assertEquals(true, nestingDeeperThan("[" + "[1]".repeat(40), 32))
        assertEquals(true, nestingDeeperThan("[" + "[1]".repeat(40) + "]".repeat(40), 32))   // the closes come too late
        assertEquals(true, nestingDeeperThan("[" + "[1] \n\t{\"a\":".repeat(20), 32))          // whitespace between, an object after
        // In JSON a comma, a closing bracket or the end follows every `]`, and each closes its level.
        assertEquals(false, nestingDeeperThan("[" + "[1],".repeat(10_000) + "[1]]", 2))
        assertEquals(false, nestingDeeperThan("""[{"a":[1] , "b":[[2] ] }]""", 4))
        assertEquals(true, nestingDeeperThan("""[{"a":[1] , "b":[[2] ] }]""", 3))
        // Ten thousand times a `]` before a `]` and a `]` before a `}`: a level that leaked once in each would show.
        assertEquals(false, nestingDeeperThan("[" + """{"a":[[1]]},""".repeat(10_000) + """{"a":[[1]]}]""", 4))
    }

    @Test fun `an overflow of the decoder's stack is a text that cannot be read`() {
        // Asked directly, past the count: decodeOrders is the second line and holds without the first.
        // On a thread with a small stack, so that the overflow does not depend on the machine.
        fun onSmallStack(block: () -> Unit): Throwable? {
            var thrown: Throwable? = null
            val thread = Thread(null, { thrown = runCatching(block).exceptionOrNull() }, "small-stack", 512L * 1024)
            thread.start()
            thread.join()
            return thrown
        }
        assertIs<SerializationException>(onSmallStack { decodeOrders("[".repeat(100_000)) })
        assertIs<SerializationException>(onSmallStack { ordersFromJson("[" + "[1]".repeat(80_000), 1) })
        assertEquals(null, onSmallStack { decodeOrders("""[{"type":"recruit","strength":5}]""") })
    }
}
