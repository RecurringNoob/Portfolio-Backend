FROM node:20.17.0-slim

# Install system dependencies for Typst binary download, including ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    xz-utils \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install Typst binary (deterministic PDF rendering — replaces Puppeteer)
# See adr/004-typst-vs-puppeteer.md
RUN curl -L https://github.com/typst/typst/releases/latest/download/typst-x86_64-unknown-linux-musl.tar.xz \
    | tar -xJ --strip-components=1 -C /usr/local/bin typst-x86_64-unknown-linux-musl/typst \
    && typst --version

WORKDIR /app

# Copy dependency manifests first (layer caching)
COPY package*.json ./
RUN npm ci --production

# Copy source
COPY . .

# Ensure tmp directory exists (ephemeral resume staging)
RUN mkdir -p tmp

EXPOSE 3000

# Health check (Render uses this)
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD curl -f http://localhost:3000/health || exit 1

CMD ["node", "src/server.js"]