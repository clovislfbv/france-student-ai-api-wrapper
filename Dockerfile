FROM node:18-slim

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy application source
COPY ./*.js ./

ENV PORT=3000
ENV NODE_ENV=production

EXPOSE 3000

# Start the server
CMD ["npm", "start"]
