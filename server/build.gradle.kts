plugins {
    kotlin("jvm")
    kotlin("plugin.serialization") version "2.3.21"
    application
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_21)
    }
}

application {
    // `./gradlew :server:installDist` produces build/install/server/bin/server, the launch
    // script the deploy image's ENTRYPOINT runs (see deploy/Dockerfile).
    mainClass.set("er.server.MainKt")
}

val ktorVersion = "3.3.3"

dependencies {
    implementation(project(":sim"))

    implementation("io.ktor:ktor-server-netty:$ktorVersion")
    implementation("io.ktor:ktor-server-content-negotiation:$ktorVersion")
    implementation("io.ktor:ktor-serialization-kotlinx-json:$ktorVersion")
    implementation("io.ktor:ktor-server-websockets:$ktorVersion")
    implementation("io.ktor:ktor-server-sessions:$ktorVersion")
    implementation("io.ktor:ktor-server-auth:$ktorVersion")
    implementation("io.ktor:ktor-server-rate-limit:$ktorVersion")
    implementation("io.ktor:ktor-server-forwarded-header:$ktorVersion")

    implementation("com.zaxxer:HikariCP:6.3.3")
    implementation("org.flywaydb:flyway-core:11.20.3")
    implementation("org.flywaydb:flyway-database-postgresql:11.20.3")
    implementation("org.postgresql:postgresql:42.7.13")
    implementation("at.favre.lib:bcrypt:0.10.2")
    implementation("ch.qos.logback:logback-classic:1.5.38")
    // Web push (round-6 Task 6): VAPID signing + payload encryption per RFC 8291/8292.
    implementation("nl.martijndwars:web-push:5.1.1")
    implementation("org.bouncycastle:bcprov-jdk18on:1.78.1")
    implementation("com.typesafe:config:1.4.9")

    testImplementation(kotlin("test"))
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.3")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    testImplementation("io.ktor:ktor-server-test-host:$ktorVersion")
    testImplementation("org.testcontainers:postgresql:1.20.6")
}

tasks.test {
    useJUnitPlatform()
    // Colima's Docker socket path defeats Ryuk's bind-mount-based container reaper
    // ("mkdir <socket>: operation not supported"). Disable it locally; the shared
    // TestDb container is process-scoped and torn down with the JVM regardless.
    environment("TESTCONTAINERS_RYUK_DISABLED", "true")
}
