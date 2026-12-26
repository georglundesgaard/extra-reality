package er.server

import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.server.testing.*
import java.io.File
import kotlin.io.path.createTempDirectory
import kotlin.test.*

/**
 * The client was served by `staticFiles("/", clientDir)` with no cache configuration at all
 * (issue #468): no `Cache-Control`, and so the exact inverse of what is safe. `index.html` — the
 * one file whose job is to name the current bundle — became heuristically cacheable (RFC 9111
 * §4.2.2 permits a heuristic lifetime when there is no validator and no explicit lifetime), while
 * the content-addressed assets, which can never change under a given name, were not marked
 * cacheable at all.
 *
 * The failure that produces is a returning player on a cached `index.html` naming an old bundle
 * against a newer server — invisible to every agent in this loop, because we all start from a
 * cold browser profile every session.
 */
class StaticCacheHeadersTest {
    private fun clientDist(): File {
        val dir = createTempDirectory("er-static-test").toFile()
        File(dir, "assets").mkdirs()
        File(dir, "assets/index-CCBHF1UB.js").writeText("console.log('bundle')")
        File(dir, "assets/index-B7t2Kq1x.css").writeText("body{}")
        File(dir, "index.html").writeText("<!doctype html><script src=\"/assets/index-CCBHF1UB.js\"></script>")
        // Copied from client/public and client/ verbatim by the build — NOT content-addressed.
        File(dir, "styles.css").writeText("body{}")
        File(dir, "sw.js").writeText("// service worker")
        return dir
    }

    @Test fun `a content-addressed asset is cacheable forever`() = testApplication {
        val dir = clientDist()
        application { clientStatic(dir) }
        val res = client.get("/assets/index-CCBHF1UB.js")
        assertEquals(HttpStatusCode.OK, res.status)
        assertEquals(
            "public, max-age=31536000, immutable",
            res.headers[HttpHeaders.CacheControl],
            "a name that can never denote different bytes should never be re-fetched",
        )
    }

    @Test fun `index html is never cached — it names the bundle`() = testApplication {
        val dir = clientDist()
        application { clientStatic(dir) }
        for (path in listOf("/index.html", "/")) {
            val res = client.get(path)
            assertEquals(HttpStatusCode.OK, res.status, path)
            val cc = res.headers[HttpHeaders.CacheControl]
            assertNotNull(cc, "$path must carry an explicit Cache-Control, or heuristic caching applies")
            assertTrue(
                cc.contains("no-cache") || cc.contains("no-store"),
                "$path must not be cacheable, was: $cc",
            )
            assertFalse(cc.contains("immutable"), "$path is the one file that must change: $cc")
        }
    }

    @Test fun `files the build does NOT fingerprint are not frozen for a year`() = testApplication {
        // styles.css and sw.js are copied through under fixed names, so an immutable year on them
        // would pin a stale stylesheet or, worse, a stale service worker.
        val dir = clientDist()
        application { clientStatic(dir) }
        for (path in listOf("/styles.css", "/sw.js")) {
            val cc = client.get(path).headers[HttpHeaders.CacheControl]
            assertNotNull(cc, path)
            assertFalse(cc.contains("immutable"), "$path is not content-addressed, was: $cc")
        }
    }

    @Test fun `the API is untouched by the static config`() = testApplication {
        val dir = clientDist()
        val deps = testDeps()
        application {
            module(deps)
            clientStatic(dir)
        }
        val res = client.get("/healthz")
        assertEquals(HttpStatusCode.OK, res.status)
        assertNull(
            res.headers[HttpHeaders.CacheControl]?.takeIf { it.contains("immutable") },
            "the asset rule must not leak onto API responses",
        )
        assertTrue(res.bodyAsText().contains("tick"), "healthz still answers normally")
    }
}
