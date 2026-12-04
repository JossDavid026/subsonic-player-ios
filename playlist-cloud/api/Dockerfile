FROM node:20-alpine

WORKDIR /app

# `npm ci` en lugar de `npm install`: instala exactamente lo que fija el
# lockfile, así una versión nueva y comprometida de una dependencia no entra
# sola en el siguiente build. `--ignore-scripts` evita que los postinstall de
# terceros ejecuten código durante la construcción de la imagen.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src

ENV NODE_ENV=production
ENV PORT=3000

# La imagen de node trae el usuario `node` sin privilegios. Corriendo como root,
# cualquier ejecución de código en el proceso empezaba siendo root dentro del
# contenedor, que es el peor punto de partida para un escape.
RUN chown -R node:node /app
USER node

EXPOSE 3000

CMD ["node", "src/server.js"]
