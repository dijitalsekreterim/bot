FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY src ./src
# Randevular /app/data içinde tutulur. Coolify'da bu klasöre kalıcı depolama (volume) bağlanmalı.
RUN mkdir -p /app/data && chown node:node /app/data
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/data/bot.db NODE_NO_WARNINGS=1
EXPOSE 3000
USER node
CMD ["node", "server.js"]
