import express from 'express';

export const app = express();

app.use(express.json());

app.get('/', (_request, response) => {
  response.json({ message: 'Hello from {{name}}' });
});

app.get('/health', (_request, response) => {
  response.json({ status: 'ok' });
});
