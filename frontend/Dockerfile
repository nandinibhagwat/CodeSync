# ==============================================================================
# Stage 1: Build Frontend Assets with Vite
# ==============================================================================
FROM node:20-alpine AS builder

WORKDIR /app/frontend

# Provide mock parent package manifest to satisfy the local 'file:..' reference in package.json
RUN echo '{"name":"real-time-code-colab","version":"1.0.0"}' > /app/package.json

# Build-time argument for backend URL accessible from the user's browser
# Defaults to http://localhost:4000 for standard local development
ARG VITE_BACKEND_URL=http://localhost:4000
ENV VITE_BACKEND_URL=$VITE_BACKEND_URL

# Copy frontend dependency manifests
COPY package.json package-lock.json ./

# Install dependencies deterministically
RUN npm ci

# Copy frontend source code
COPY . .

# Build production bundle with Vite
RUN npm run build

# ==============================================================================
# Stage 2: Serve Production Assets with Nginx Alpine
# ==============================================================================
FROM nginx:1.27-alpine AS runner

# Remove default nginx welcome page
RUN rm -rf /usr/share/nginx/html/*

# Copy compiled static assets from builder stage
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

# Copy custom Nginx configuration supporting SPA routing and reverse-proxying
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Expose web server port
EXPOSE 80

# Health check using wget included in Alpine
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://localhost/healthz || exit 1

# Start Nginx in foreground
CMD ["nginx", "-g", "daemon off;"]
