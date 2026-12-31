FROM node:22-alpine
WORKDIR /app
COPY *.mjs ./
USER node
ENV HOST=0.0.0.0 PORT=8031
CMD ["node", "server.mjs"]
