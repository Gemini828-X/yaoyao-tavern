FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY examples ./examples
ENV PORT=8765
EXPOSE 8765
CMD ["node", "src/server.js"]
