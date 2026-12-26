# No dependencies to install, so no package manager step and no lockfile to drift.
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=8081
EXPOSE 8081
# Railway sets PORT; server.js honours it and falls back to 8081.
CMD ["node", "server.js"]
