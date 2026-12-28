import { Collection } from 'mongodb';
import { getDatabase } from '../config/database';
import { CepResult, CepResultStatus, CreateCepResultInput } from '../models/CepResult';

export class CepResultRepository {
  private getCollection(): Collection<CepResult> {
    return getDatabase().collection<CepResult>('cep_results');
  }

  /**
   * Grava o resultado do CEP. Se ele já existe (mensagem entregue de novo), não faz nada.
   */
  async createIfAbsent({ crawl_id, cep, ...input }: CreateCepResultInput): Promise<void> {
    await this.getCollection().updateOne(
      { crawl_id, cep },
      { $setOnInsert: { ...input, processed_at: new Date() } },
      { upsert: true }
    );
  }

  async findByCrawlId(
    crawlId: string,
    page: number = 1,
    limit: number = 50
  ): Promise<{ data: CepResult[]; total: number }> {
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.getCollection()
        .find({ crawl_id: crawlId })
        .sort({ cep: 1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      this.getCollection().countDocuments({ crawl_id: crawlId }),
    ]);

    return { data, total };
  }

  async countByStatus(crawlId: string): Promise<{ success: number; error: number }> {
    const count = (status: CepResultStatus) =>
      this.getCollection().countDocuments({ crawl_id: crawlId, status });
    const [success, error] = await Promise.all([count('success'), count('error')]);
    return { success, error };
  }
}
