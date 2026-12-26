# Extra Reality — deploy image.
#
# Three stages: build the server distribution with the project's own Gradle wrapper (the repo
# pins Gradle 9.6.1 via gradle/wrapper/gradle-wrapper.properties, so a fixed-version `gradle:*`
# base image would fight the wrapper — a plain JDK 21 image that runs `./gradlew` itself always
# matches whatever the repo asks for), build the client with a Node image, then assemble a slim
# JRE-only runtime image from just the two output directories.
#
# Build from the repo root: `docker build -f deploy/Dockerfile .` (docker-compose.yml sets this
# context for you).

# ---- Stage 1: server (Gradle :server:installDist) -------------------------------------------
FROM eclipse-temurin:21-jdk AS server-build
WORKDIR /build

# Wrapper + build files first so dependency resolution layers are cached across source-only edits.
COPY gradlew gradlew.bat build.gradle.kts settings.gradle.kts gradle.properties ./
COPY gradle ./gradle
COPY sim ./sim
COPY server ./server

RUN ./gradlew :server:installDist --no-daemon

# ---- Stage 2: client (Vite build) ----------------------------------------------------------
FROM node:22-alpine AS client-build
WORKDIR /build

COPY client/package.json client/package-lock.json ./
RUN npm ci

COPY client ./
RUN npm run build

# ---- Stage 3: runtime -----------------------------------------------------------------------
FROM eclipse-temurin:21-jre AS runtime
WORKDIR /app

# `installDist` output: bin/server (launch script) + lib/*.jar.
COPY --from=server-build /build/server/build/install/server ./
# `serve` statically hosts ./client/dist relative to the process's working directory (see
# runServe in server/src/main/kotlin/er/server/Main.kt) — WORKDIR here is /app, so this must
# land at /app/client/dist.
COPY --from=client-build /build/dist ./client/dist

EXPOSE 8080
ENTRYPOINT ["/app/bin/server"]
CMD ["serve"]
