FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
COPY backend ./backend
COPY tests ./tests
COPY config ./config
COPY contracts ./contracts

ENV NODE_ENV=production
ENV PORT=3210
ENV DATABASE_PATH=/data/skyline.db
ENV CITIZEN_CONNECT_CONFIG=/app/config/docker.json

RUN npm test
RUN mkdir -p /data

EXPOSE 3210
VOLUME ["/data"]

CMD ["npm", "start"]
