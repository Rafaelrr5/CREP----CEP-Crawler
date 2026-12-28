import 'dotenv/config'; // primeiro: os módulos abaixo leem process.env ao carregar
import express, { Application, NextFunction, Request, Response } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import client from 'prom-client';
import { closeDatabase, connectToDatabase, getDatabase } from './config/database';
import { getQueueUrl, getSQSClient } from './config/queue';
import { GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { crawlService } from './controllers/CepController';
import cepRoutes from './routes/cepRoutes';
import logger from './utils/logger';

const app: Application = express();
const PORT = process.env.PORT || 3000;
const RATE_WINDOW_MS = parseInt(process.env.API_RATE_LIMIT_WINDOW_MS || '60000', 10);
const RATE_MAX = parseInt(process.env.API_RATE_LIMIT_MAX || '200', 10);

// Prometheus metrics
client.collectDefaultMetrics();
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.05, 0.1, 0.2, 0.5, 1, 2, 5],
});

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Logging middleware
app.use((req, _res, next) => {
  logger.info({ method: req.method, path: req.path }, 'HTTP request received');
  next();
});

// HTTP metrics middleware
app.use((req, res, next) => {
  const end = httpRequestDuration.startTimer();

  res.on('finish', () => {
    const route = req.route?.path ?? 'unmatched';
    end({ method: req.method, route, status_code: res.statusCode });
  });

  next();
});

// Metrics endpoint
app.get('/metrics', async (_req: Request, res: Response) => {
  res.set('Content-Type', client.register.contentType);
  res.end(await client.register.metrics());
});

// Health check
app.get('/health', async (_req: Request, res: Response) => {
  const health = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    mongo: 'unknown' as 'unknown' | 'ok' | 'error',
    queue: 'unknown' as 'unknown' | 'ok' | 'error',
  };

  try {
    const db = getDatabase();
    await db.command({ ping: 1 });
    health.mongo = 'ok';
  } catch (error) {
    logger.error({ err: error }, 'Healthcheck MongoDB failed');
    health.mongo = 'error';
    health.status = 'error';
  }

  try {
    const queueUrl = getQueueUrl('primary');
    const sqs = getSQSClient();
    await sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: queueUrl,
        AttributeNames: ['QueueArn'],
      })
    );
    health.queue = 'ok';
  } catch (error) {
    logger.error({ err: error }, 'Healthcheck queue failed');
    health.queue = 'error';
    health.status = 'error';
  }

  const statusCode = health.status === 'ok' ? 200 : 503;
  res.status(statusCode).json(health);
});

// Rate limiting (depois de /health e /metrics, para não bloquear o monitoramento)
const limiter = rateLimit({
  windowMs: RATE_WINDOW_MS,
  limit: RATE_MAX,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});
app.use(limiter);

// Rotas
app.use('/cep', cepRoutes);
app.use('/', cepRoutes);

// Rota 404
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: 'Rota não encontrada',
  });
});

// Error handler
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, 'Erro não tratado');
  res.status(500).json({
    error: 'Erro interno do servidor',
  });
});

// Inicializar servidor
const startServer = async () => {
  try {
    // Conectar ao MongoDB
    await connectToDatabase();

    const server = app.listen(PORT, () => logger.info({ port: PORT }, 'API rodando'));

    // Para de aceitar requisições, termina os envios para a fila e só então sai
    const shutdown = () => {
      logger.info('Encerrando API...');
      server.close(async () => {
        await crawlService.drain();
        await closeDatabase();
      });
      server.closeIdleConnections();
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  } catch (error) {
    logger.fatal({ err: error }, 'Erro ao iniciar servidor');
    process.exit(1);
  }
};

startServer();
