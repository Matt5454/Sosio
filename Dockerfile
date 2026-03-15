FROM node:20-alpine

WORKDIR /app

# Instalace závislostí
COPY package.json ./
RUN npm install --omit=dev

# Zkopírování zdrojového kódu
COPY . .

# Port
EXPOSE 7000

ENV PORT=7000
ENV NODE_ENV=production

CMD ["node", "addon.js"]
