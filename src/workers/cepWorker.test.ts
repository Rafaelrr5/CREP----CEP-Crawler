import { CepWorker, retryDelaySeconds } from './cepWorker';
import { QueueConsumer } from '../queue/consumer';
import { ViaCepService } from '../services/ViaCepService';
import { CrawlRepository } from '../repositories/CrawlRepository';
import { CepResultRepository } from '../repositories/CepResultRepository';
import WebhookService from '../services/WebhookService';

const setup = (queueType: 'primary' | 'dlq') => {
  const consumer = {
    getQueueType: () => queueType,
    deleteMessage: jest.fn().mockResolvedValue(undefined),
    retryIn: jest.fn().mockResolvedValue(undefined),
  };
  const viaCep = { consultarCep: jest.fn() };
  const crawls = {
    markRunning: jest.fn(),
    syncCounters: jest.fn(),
    finishIfComplete: jest.fn().mockResolvedValue(null),
  };
  const results = {
    createIfAbsent: jest.fn(),
    countByStatus: jest.fn().mockResolvedValue({ success: 0, error: 1 }),
  };
  const webhook = { notifyCrawlFinished: jest.fn() };
  const worker = new CepWorker(
    consumer as unknown as QueueConsumer,
    viaCep as unknown as ViaCepService,
    crawls as unknown as CrawlRepository,
    results as unknown as CepResultRepository,
    webhook as unknown as WebhookService
  );
  return { worker, consumer, viaCep, crawls, results, webhook };
};

const message = (receiveCount = 1) => ({
  receiptHandle: 'r1',
  receiveCount,
  body: { crawl_id: 'c1', cep: '01001000' },
});

describe('CepWorker', () => {
  it('reagenda a mensagem com espera crescente quando o ViaCEP falha', async () => {
    const { worker, consumer, viaCep, results } = setup('primary');
    viaCep.consultarCep.mockRejectedValue(new Error('timeout'));

    await worker.processMessage(message(2));

    expect(consumer.retryIn).toHaveBeenCalledWith('r1', 2);
    expect(consumer.deleteMessage).not.toHaveBeenCalled();
    expect(results.createIfAbsent).not.toHaveBeenCalled();
  });

  it('na DLQ registra a falha como resultado e remove a mensagem', async () => {
    const { worker, consumer, viaCep, results } = setup('dlq');
    viaCep.consultarCep.mockRejectedValue(new Error('timeout'));

    await worker.processMessage(message());

    expect(results.createIfAbsent).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'error', error_message: 'timeout' })
    );
    expect(consumer.deleteMessage).toHaveBeenCalledWith('r1');
  });

  it('não remove a mensagem se o banco falhar ao gravar', async () => {
    const { worker, consumer, viaCep, results } = setup('dlq');
    viaCep.consultarCep.mockResolvedValue({ cep: '01001-000' });
    results.createIfAbsent.mockRejectedValue(new Error('mongo fora'));

    await worker.processMessage(message());

    expect(consumer.deleteMessage).not.toHaveBeenCalled();
    expect(consumer.retryIn).toHaveBeenCalled();
  });

  it('descarta mensagem inválida sem consultar o ViaCEP', async () => {
    const { worker, consumer, viaCep } = setup('primary');

    await worker.processMessage({ ...message(), body: null });

    expect(viaCep.consultarCep).not.toHaveBeenCalled();
    expect(consumer.deleteMessage).toHaveBeenCalledWith('r1');
  });

  it('retryDelaySeconds dobra a cada entrega e respeita o teto', () => {
    expect([1, 2, 3].map((n) => retryDelaySeconds(n, 1000))).toEqual([1, 2, 4]);
    expect(retryDelaySeconds(30, 1000)).toBe(900);
  });
});
