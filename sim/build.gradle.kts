plugins {
    kotlin("jvm")
    // Mutation testing (issue #172), on demand: `./gradlew :sim:pitest`. Diagnostic, not a gate —
    // nothing in the normal build depends on it, and `test` is untouched.
    id("info.solidsoft.pitest") version "1.19.0"
}
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_21)
    }
}
dependencies {
    testImplementation(kotlin("test"))
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.3")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
tasks.test { useJUnitPlatform() }

/**
 * pitest over the sim only — the server's tests are Testcontainers-bound and slow, and the sim is
 * where the math that decides games lives (battle, front, supply, economy).
 *
 * DEFAULTS mutators for the baseline: the point of the first run is a number to reason from, and
 * a hand-picked mutator set would make that number an argument rather than a measurement.
 */
pitest {
    targetClasses.set(listOf("er.sim.*"))
    targetTests.set(listOf("er.sim.*"))
    // pitest needs its own JUnit 5 bridge; version-matched to the plugin above.
    junit5PluginVersion.set("1.2.1")
    outputFormats.set(listOf("HTML", "XML"))
    // Overwrite in place rather than accumulating dated directories: the report is a working
    // artifact under build/ (already gitignored), and a stable path is what the docs can name.
    timestampedReports.set(false)
    threads.set(Runtime.getRuntime().availableProcessors())
}
