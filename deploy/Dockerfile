FROM node:24-bookworm-slim
WORKDIR /srv/site
RUN mkdir -p /home/node/rankdata && chown node:node /home/node/rankdata
COPY --chown=node:node *.js index.html bravura-subset.otf LICENSE THIRD-PARTY-NOTICES.md ./
COPY --chown=node:node data/*.json ./data/
COPY --chown=node:node samples/*.json ./samples/
COPY --chown=node:node server/ranking.cjs ./server/
USER node
ENV SMF_CONTAINER=1 SMF_DB=/home/node/rankdata/best.sqlite PORT=8787
CMD ["node", "server/ranking.cjs"]
