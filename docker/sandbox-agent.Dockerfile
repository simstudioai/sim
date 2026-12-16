# ========================================
# Carrier image for sim-sandbox-agent, the daemon inside every self-hosted sandbox.
#
# Holds /sim-sandbox-agent, compiled for the platform being built
# (`docker buildx build --platform linux/amd64,linux/arm64`). It never runs as a
# sandbox itself: a Kubernetes init container runs
# `/sim-sandbox-agent install /opt/sim-agent/sim-sandbox-agent` to copy the
# binary into a shared volume, so any sandbox image can start the agent without
# baking it in.
# ========================================

# ========================================
# Base Stage: Debian (glibc) Bun, matching the Debian sandbox images. Pinned by
# digest (the multi-arch index), so a retagged base cannot change the binary.
# ========================================
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS base

# ========================================
# Pruner Stage: Emit the monorepo subset @sim/sandbox-agent builds from
# ========================================
FROM base AS pruner
WORKDIR /app

COPY . .

RUN TURBO_VERSION="$(bun -e "console.log(require('./package.json').devDependencies.turbo)")" && \
    bunx --bun "turbo@${TURBO_VERSION}" prune @sim/sandbox-agent --docker

# ========================================
# Builder Stage: Compile a single self-contained binary
# ========================================
FROM base AS builder
WORKDIR /app

COPY --from=pruner /app/out/json/ ./
COPY --from=pruner /app/out/bun.lock ./bun.lock

# Not --frozen-lockfile: the narrowed manifests no longer match the pruned
# lockfile. Bun keeps every locked resolution, and full-repository CI owns
# frozen-lockfile validation.
RUN --mount=type=cache,id=bun-cache,target=/root/.bun/install/cache \
    bun install --linker=hoisted --omit=dev --ignore-scripts

COPY --from=pruner /app/out/full/ ./

# Compiles for the build container's own platform, which buildx sets to the
# target platform. Bun inlines NODE_ENV at build time.
RUN cd apps/sandbox-agent && \
    NODE_ENV=production bun build --compile --minify src/main.ts --outfile /out/sim-sandbox-agent && \
    /out/sim-sandbox-agent install /out/verified-copy && \
    rm /out/verified-copy

# ========================================
# Runner Stage: The binary on a shell-less glibc runtime. A compiled Bun binary
# is dynamically linked against glibc, so `scratch` (no loader) cannot exec it.
# Distroless cc matches the builder's Debian release and is pinned by digest.
# ========================================
FROM gcr.io/distroless/cc-debian13@sha256:e8343d4a7da8bb210df0c3ea29de38bbadbba6c773bed0cd8bde506fca3a5c44

LABEL org.opencontainers.image.source="https://github.com/simstudioai/sim" \
    org.opencontainers.image.description="Sim sandbox agent, injected into every Kubernetes sandbox pod by an init container"

COPY --from=builder /out/sim-sandbox-agent /sim-sandbox-agent

ENTRYPOINT ["/sim-sandbox-agent"]
