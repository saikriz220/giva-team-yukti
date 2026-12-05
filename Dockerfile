FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node server.mjs workflow.mjs gemini.mjs ./
COPY --chown=node:node public/ ./public/
USER node
CMD ["node", "server.mjs"]
