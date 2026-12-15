FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production STUDENT_API_HOST=0.0.0.0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./server/
USER node
CMD ["npm", "start"]
