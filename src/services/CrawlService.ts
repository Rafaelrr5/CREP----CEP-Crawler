import { CrawlRepository } from '../repositories/CrawlRepository';
import { CepResultRepository } from '../repositories/CepResultRepository';
import { QueueProducer } from '../queue/producer';
import { Crawl } from '../models/Crawl';
import { CepResult } from '../models/CepResult';
import logger from '../utils/logger';

export class CrawlService {
  private crawlRepository: CrawlRepository;
  private cepResultRepository: CepResultRepository;
  private queueProducer: QueueProducer;
  private pendingEnqueues = new Set<Promise<void>>();

  constructor() {
    this.crawlRepository = new CrawlRepository();
    this.cepResultRepository = new CepResultRepository();
    this.queueProducer = new QueueProducer();
  }

  /**
   * Registra o crawl e devolve o controle. O envio para a fila continua em segundo plano.
   */
  async startCrawl(
    crawlId: string,
    cepStart: string,
    cepEnd: string,
    ceps: string[]
  ): Promise<void> {
    await this.crawlRepository.create({
      _id: crawlId,
      cep_start: cepStart,
      cep_end: cepEnd,
      total: ceps.length,
    });

    const enqueue = this.enqueue(crawlId, ceps).finally(() => this.pendingEnqueues.delete(enqueue));
    this.pendingEnqueues.add(enqueue);
  }

  /** Espera os envios em andamento, para o encerramento da API não deixar crawls pela metade. */
  async drain(): Promise<void> {
    await Promise.all(this.pendingEnqueues);
  }

  private async enqueue(crawlId: string, ceps: string[]): Promise<void> {
    try {
      await this.queueProducer.sendBatch(crawlId, ceps);
    } catch (error) {
      logger.error({ err: error, crawlId }, 'Erro ao enfileirar crawl');
      await this.crawlRepository.updateStatus(crawlId, 'failed').catch((err) => {
        logger.error({ err, crawlId }, 'Erro ao marcar crawl como falho');
      });
    }
  }

  async getCrawlStatus(crawlId: string): Promise<Crawl | null> {
    return this.crawlRepository.findById(crawlId);
  }

  async getCrawlResults(
    crawlId: string,
    page: number,
    limit: number
  ): Promise<{ data: CepResult[]; total: number } | null> {
    // Verificar se o crawl existe
    const crawl = await this.crawlRepository.findById(crawlId);
    if (!crawl) {
      return null;
    }

    // Buscar resultados paginados
    return this.cepResultRepository.findByCrawlId(crawlId, page, limit);
  }

  async getDashboardSummary() {
    return this.crawlRepository.getSummary();
  }
}
