import 'dotenv/config';
import Bottleneck from 'bottleneck';
import { closeDatabase, connectToDatabase } from '../config/database';
import { closeRedis } from '../config/redis';
import { QueueConsumer, QueueMessage } from '../queue/consumer';
import { CepMessage } from '../queue/types';
import { ViaCepService } from '../services/ViaCepService';
import { CrawlRepository } from '../repositories/CrawlRepository';
import { CepResultRepository } from '../repositories/CepResultRepository';
import WebhookService from '../services/WebhookService';
import { CreateCepResultInput } from '../models/CepResult';
import logger from '../utils/logger';

const MESSAGE_CONCURRENCY = parseInt(process.env.WORKER_CONCURRENCY || '10', 10);
const RETRY_DELAY_MS = parseInt(process.env.WORKER_RETRY_DELAY_MS || '1000', 10);
const VIACEP_RATE_PER_SECOND = parseInt(process.env.VIACEP_RATE_LIMIT || '10', 10);
const VIACEP_MAX_CONCURRENT = parseInt(process.env.VIACEP_RATE_LIMIT_CONCURRENCY || '5', 10);
const WORKER_QUEUE_TYPE = process.env.WORKER_QUEUE_TYPE === 'dlq' ? 'dlq' : 'primary';

/** Espera antes da próxima tentativa: 1s, 2s, 4s... (o SQS só aceita segundos inteiros) */
export const retryDelaySeconds = (receiveCount: number, baseMs = RETRY_DELAY_MS): number =>
  Math.min(Math.ceil((baseMs * 2 ** (receiveCount - 1)) / 1000), 900);

export class CepWorker {
  private viaCepLimiter = new Bottleneck({
    reservoir: VIACEP_RATE_PER_SECOND,
    reservoirRefreshAmount: VIACEP_RATE_PER_SECOND,
    reservoirRefreshInterval: 1000,
    maxConcurrent: VIACEP_MAX_CONCURRENT,
  });

  constructor(
    private consumer = new QueueConsumer(WORKER_QUEUE_TYPE),
    private viaCepService = new ViaCepService(),
    private crawlRepository = new CrawlRepository(),
    private cepResultRepository = new CepResultRepository(),
    private webhookService = new WebhookService()
  ) {}

  /** Consome a fila até stop() ser chamado, terminando as mensagens já recebidas. */
  async run(): Promise<void> {
    logger.info({ queueType: this.consumer.getQueueType() }, 'Worker iniciado');

    while (this.consumer.getIsRunning()) {
      try {
        const messages = await this.consumer.receiveMessages(MESSAGE_CONCURRENCY);
        await Promise.all(messages.map((message) => this.processMessage(message)));
      } catch (error) {
        logger.error({ err: error }, 'Erro no loop principal do worker');
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }

  stop(): void {
    this.consumer.stop();
  }

  async processMessage(message: QueueMessage): Promise<void> {
    const { body, receiptHandle, receiveCount } = message;
    const isDlq = this.consumer.getQueueType() === 'dlq';

    try {
      if (!body) {
        // Repetir não conserta um corpo inválido
        logger.error('Mensagem inválida descartada');
        await this.consumer.deleteMessage(receiptHandle);
        return;
      }

      await this.crawlRepository.markRunning(body.crawl_id);
      await this.saveResult(await this.consultar(body, isDlq));
      await this.consumer.deleteMessage(receiptHandle);
    } catch (error) {
      // Sem deleteMessage a fila entrega de novo; depois de maxReceiveCount, vai para a DLQ
      const delay = retryDelaySeconds(receiveCount);
      logger.warn({ err: error, ...body, receiveCount, delay }, 'Falha ao processar CEP');
      await this.consumer.retryIn(receiptHandle, delay).catch((err) => {
        logger.warn({ err }, 'Falha ao reagendar; a mensagem volta pelo timeout de visibilidade');
      });
    }
  }

  /**
   * Na fila principal, uma falha do ViaCEP é lançada para a mensagem ser repetida.
   * Na DLQ as tentativas acabaram: a falha vira o resultado do CEP, e o crawl consegue terminar.
   */
  private async consultar(
    { crawl_id, cep }: CepMessage,
    isDlq: boolean
  ): Promise<CreateCepResultInput> {
    try {
      const data = await this.viaCepLimiter.schedule(() => this.viaCepService.consultarCep(cep));
      return data
        ? { crawl_id, cep, data, status: 'success', error_message: null }
        : { crawl_id, cep, data, status: 'error', error_message: 'CEP não encontrado' };
    } catch (error) {
      if (!isDlq) throw error;
      const error_message = error instanceof Error ? error.message : 'Erro desconhecido';
      return { crawl_id, cep, data: null, status: 'error', error_message };
    }
  }

  /** Pode rodar duas vezes para o mesmo CEP (entrega repetida) sem contar em dobro. */
  private async saveResult(result: CreateCepResultInput): Promise<void> {
    const { crawl_id } = result;

    await this.cepResultRepository.createIfAbsent(result);
    const counts = await this.cepResultRepository.countByStatus(crawl_id);
    await this.crawlRepository.syncCounters(crawl_id, counts);

    const finishedCrawl = await this.crawlRepository.finishIfComplete(crawl_id);
    if (finishedCrawl) {
      logger.info({ crawl_id }, 'Crawl concluído');
      await this.webhookService.notifyCrawlFinished(finishedCrawl);
    }
  }
}

const main = async () => {
  await connectToDatabase();
  const worker = new CepWorker();

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => worker.stop());
  }

  await worker.run();
  await closeDatabase();
  closeRedis();
};

if (require.main === module) {
  main().catch((error) => {
    logger.fatal({ err: error }, 'Erro fatal no worker');
    process.exit(1);
  });
}
