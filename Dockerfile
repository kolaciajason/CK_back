FROM mcr.microsoft.com/playwright:v1.66.1-noble

WORKDIR /app

ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN apt-get update && apt-get install -y --no-install-recommends xvfb && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund

COPY . .

EXPOSE 3001

CMD ["xvfb-run", "-a", "-s", "-screen 0 1366x768x24", "node", "app.js"]
