# ==============================================================================
# Stage 1: Build Dependencies
# ==============================================================================
FROM node:20-alpine AS builder

WORKDIR /app

# Install build tools required for native modules (e.g., bcrypt on musl/Alpine)
RUN apk add --no-cache python3 make g++

# Copy dependency manifests first to leverage Docker layer caching
COPY package.json package-lock.json ./

# Install production dependencies only using reproducible clean install
RUN npm ci --omit=dev && npm cache clean --force

# ==============================================================================
# Stage 2: Production Runtime
# ==============================================================================
FROM node:20-alpine AS runner

WORKDIR /app

# Set default production environment variables (overridable at container runtime)
ENV NODE_ENV=production \
    PORT=4000

# Copy node_modules from builder stage
COPY --from=builder /app/node_modules ./node_modules
COPY package.json ./

# Copy backend application source code
COPY . .

# Run as built-in non-root user 'node' for security
USER node

# Expose backend service port
EXPOSE 4000

# Container healthcheck using Node.js built-in HTTP module (no extra curl package required)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e 'require("http").get("http://localhost:" + (process.env.PORT || 4000) + "/api/health", (res) => process.exit(res.statusCode === 200 ? 0 : 1)).on("error", () => process.exit(1))'

# Production startup command
CMD ["node", "server.js"]
