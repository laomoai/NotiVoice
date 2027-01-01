FROM node:24-bookworm-slim
WORKDIR /opt/notivoice
RUN mkdir /data && chown node:node /data
COPY server/*.mjs server/
COPY server/schema.sql server/VERSION server/
COPY server/public/ server/public/
USER node
ENV HOST=0.0.0.0 DB_PATH=/data/notivoice.sqlite
CMD ["node","server/start.mjs"]
