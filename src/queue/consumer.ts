import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
} from '@aws-sdk/client-sqs';
import { getSQSClient, getQueueUrl } from '../config/queue';
import logger from '../utils/logger';
import { parseCepMessage, CepMessage } from './types';

export interface QueueMessage {
  receiptHandle: string;
  /** Quantas vezes a fila já entregou esta mensagem (1 na primeira) */
  receiveCount: number;
  /** null quando o corpo é inválido */
  body: CepMessage | null;
}

export class QueueConsumer {
  private sqs = getSQSClient();
  private queueUrl: string;
  private abort = new AbortController();

  constructor(private queueType: 'primary' | 'dlq' = 'primary') {
    this.queueUrl = getQueueUrl(queueType);
  }

  async receiveMessages(maxMessages: number = 10): Promise<QueueMessage[]> {
    try {
      const result = await this.sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: this.queueUrl,
          MaxNumberOfMessages: Math.min(maxMessages, 10), // limite do SQS
          WaitTimeSeconds: 20, // Long polling
          VisibilityTimeout: 30,
          MessageSystemAttributeNames: ['ApproximateReceiveCount'],
        }),
        { abortSignal: this.abort.signal }
      );

      return (result.Messages ?? []).map((msg) => ({
        receiptHandle: msg.ReceiptHandle!,
        receiveCount: Number(msg.Attributes?.ApproximateReceiveCount ?? 1),
        body: parseCepMessage(msg.Body),
      }));
    } catch (error) {
      if (!this.getIsRunning()) return []; // long polling cancelado pelo stop()
      throw error;
    }
  }

  async deleteMessage(receiptHandle: string): Promise<void> {
    await this.sqs.send(
      new DeleteMessageCommand({ QueueUrl: this.queueUrl, ReceiptHandle: receiptHandle })
    );
  }

  /** Devolve a mensagem para a fila, visível de novo só depois de `seconds`. */
  async retryIn(receiptHandle: string, seconds: number): Promise<void> {
    await this.sqs.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: this.queueUrl,
        ReceiptHandle: receiptHandle,
        VisibilityTimeout: seconds,
      })
    );
  }

  stop(): void {
    this.abort.abort();
    logger.info({ queueType: this.queueType }, 'Consumo da fila encerrado');
  }

  getIsRunning(): boolean {
    return !this.abort.signal.aborted;
  }

  getQueueType(): 'primary' | 'dlq' {
    return this.queueType;
  }
}
