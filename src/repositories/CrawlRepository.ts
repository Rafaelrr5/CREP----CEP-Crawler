import { Collection } from 'mongodb';
import { getDatabase } from '../config/database';
import { Crawl, CreateCrawlInput, CrawlStatus } from '../models/Crawl';

export class CrawlRepository {
  private getCollection(): Collection<Crawl> {
    return getDatabase().collection<Crawl>('crawls');
  }

  async create(input: CreateCrawlInput): Promise<Crawl> {
    const crawl: Crawl = {
      ...input,
      status: 'pending',
      processed: 0,
      success: 0,
      error: 0,
      created_at: new Date(),
      updated_at: new Date(),
    };

    await this.getCollection().insertOne(crawl);
    return crawl;
  }

  async findById(crawlId: string): Promise<Crawl | null> {
    return this.getCollection().findOne({ _id: crawlId });
  }

  async updateStatus(crawlId: string, status: CrawlStatus): Promise<void> {
    await this.getCollection().updateOne(
      { _id: crawlId },
      {
        $set: {
          status,
          updated_at: new Date(),
        },
      }
    );
  }

  async markRunning(crawlId: string): Promise<void> {
    await this.getCollection().updateOne(
      { _id: crawlId, status: 'pending' },
      { $set: { status: 'running', updated_at: new Date() } }
    );
  }

  /**
   * Atualiza os contadores com o total já gravado em cep_results.
   * Resultados só são inseridos, então as contagens só crescem: com $max, um worker
   * atrasado nunca sobrescreve um valor mais novo.
   */
  async syncCounters(crawlId: string, counts: { success: number; error: number }): Promise<void> {
    await this.getCollection().updateOne(
      { _id: crawlId },
      {
        $max: { ...counts, processed: counts.success + counts.error },
        $set: { updated_at: new Date() },
      }
    );
  }

  /**
   * Marca o crawl como concluído se todos os CEPs foram processados.
   * Só uma chamada recebe o crawl de volta; as demais recebem null.
   */
  async finishIfComplete(crawlId: string): Promise<Crawl | null> {
    return this.getCollection().findOneAndUpdate(
      {
        _id: crawlId,
        status: { $ne: 'finished' },
        $expr: { $gte: ['$processed', '$total'] },
      },
      { $set: { status: 'finished', updated_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  async getSummary(limitRecent: number = 10): Promise<{
    totals: Record<string, number>;
    aggregate: {
      totalCrawls: number;
      totalProcessed: number;
      totalSuccess: number;
      totalErrors: number;
    };
    recent: Crawl[];
  }> {
    const [byStatus, recent, totalCrawls] = await Promise.all([
      this.getCollection()
        .aggregate([
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
              processed: { $sum: '$processed' },
              success: { $sum: '$success' },
              error: { $sum: '$error' },
            },
          },
        ])
        .toArray(),
      this.getCollection().find().sort({ created_at: -1 }).limit(limitRecent).toArray(),
      this.getCollection().countDocuments(),
    ]);

    const totals: Record<string, number> = {};
    let totalProcessed = 0;
    let totalSuccess = 0;
    let totalErrors = 0;

    byStatus.forEach((item) => {
      totals[item._id] = item.count;
      totalProcessed += item.processed || 0;
      totalSuccess += item.success || 0;
      totalErrors += item.error || 0;
    });

    return {
      totals,
      aggregate: {
        totalCrawls,
        totalProcessed,
        totalSuccess,
        totalErrors,
      },
      recent,
    };
  }
}
