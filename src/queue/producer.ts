import pLimit from 'p-limit';
import { SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { getSQSClient, getQueueUrl } from '../config/queue';
import { createCepMessage } from './types';
import logger from '../utils/logger';

const BATCH_SIZE = 10; // limite do SQS por lote
const MAX_PARALLEL_BATCHES = 10;
const SEND_ATTEMPTS = 3;

export class QueueProducer {
  private sqs = getSQSClient();
  private queueUrl = getQueueUrl();

  async sendBatch(crawlId: string, ceps: string[]): Promise<void> {
    const limit = pLimit(MAX_PARALLEL_BATCHES);
    const batches: Promise<void>[] = [];

    for (let i = 0; i < ceps.length; i += BATCH_SIZE) {
      const batch = ceps.slice(i, i + BATCH_SIZE);
      batches.push(limit(() => this.sendWithRetry(crawlId, batch)));
    }

    await Promise.all(batches);
    logger.info({ crawlId, total: ceps.length }, 'Mensagens enfileiradas');
  }

  /**
   * O SQS pode aceitar só parte do lote e ainda responder 200: reenvia o que faltou.
   */
  private async sendWithRetry(crawlId: string, ceps: string[]): Promise<void> {
    let pending = ceps;

    for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt++) {
      const result = await this.sqs.send(
        new SendMessageBatchCommand({
          QueueUrl: this.queueUrl,
          Entries: pending.map((cep, index) => ({
            Id: String(index),
            MessageBody: JSON.stringify(createCepMessage(crawlId, cep)),
          })),
        })
      );

      const failed = result.Failed ?? [];
      if (failed.length === 0) return;

      logger.warn({ crawlId, attempt, failed }, 'Parte do lote foi recusada pela fila');
      pending = failed.map(({ Id }) => pending[Number(Id)]);
    }

    throw new Error(`${pending.length} mensagens recusadas pela fila`);
  }
}
