import { QueueProducer } from './producer';
import { getSQSClient } from '../config/queue';

jest.mock('../config/queue');
const send = jest.fn();
(getSQSClient as jest.Mock).mockReturnValue({ send });

const ceps = Array.from({ length: 12 }, (_, i) => String(i).padStart(8, '0'));
const sentCeps = (call: number) =>
  send.mock.calls[call][0].input.Entries.map(
    (entry: { MessageBody: string }) => JSON.parse(entry.MessageBody).cep
  );

describe('QueueProducer', () => {
  beforeEach(() => send.mockReset());

  it('divide em lotes de 10', async () => {
    send.mockResolvedValue({});
    await new QueueProducer().sendBatch('c1', ceps);
    expect([sentCeps(0).length, sentCeps(1).length]).toEqual([10, 2]);
  });

  it('reenvia só as mensagens recusadas', async () => {
    send.mockResolvedValueOnce({ Failed: [{ Id: '1' }] }).mockResolvedValue({});
    await new QueueProducer().sendBatch('c1', ceps.slice(0, 3));
    expect(send).toHaveBeenCalledTimes(2);
    expect(sentCeps(1)).toEqual([ceps[1]]);
  });

  it('falha se a fila continuar recusando', async () => {
    send.mockResolvedValue({ Failed: [{ Id: '0' }] });
    await expect(new QueueProducer().sendBatch('c1', ceps.slice(0, 1))).rejects.toThrow(
      '1 mensagens recusadas pela fila'
    );
    expect(send).toHaveBeenCalledTimes(3);
  });
});
