// Teste ponta a ponta contra uma stack no ar (API, workers, Mongo, fila e Redis reais).
// Só o ViaCEP é falso: veja viacep-stub.mjs.
import assert from 'node:assert/strict';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

const API = process.env.API_URL || 'http://localhost:3000';
const STUB = process.env.STUB_URL || 'http://localhost:4000';
const SQS = process.env.SQS_URL || 'http://localhost:9324';
const TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS || 90_000);

const get = async (url) => {
  const res = await fetch(url);
  return { status: res.status, body: await res.json() };
};
const post = async (body) => {
  const res = await fetch(`${API}/cep/crawl`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok    ${name}`);
  } catch (error) {
    failures++;
    console.log(
      `FALHA ${name}\n      ${error.message.split('\n').filter(Boolean).join('\n      ')}`
    );
  }
};

const invalid = await post({ cep_start: 1001000, cep_end: 1001019 });
check('CEP numérico (não string) responde 400', () => assert.equal(invalid.status, 400));

const started = await post({ cep_start: '01001000', cep_end: '01001019' });
check('POST responde 202 com o total', () => {
  assert.equal(started.status, 202);
  assert.equal(started.body.total, 20);
});

const url = `${API}/cep/crawl/${started.body.crawl_id}`;
const first = await get(url);
check('crawl pode ser consultado logo após o 202', () => assert.equal(first.status, 200));

// O SQS pode entregar a mesma mensagem mais de uma vez, e alguém pode publicar lixo na fila
const sqs = new SQSClient({
  region: 'us-east-1',
  endpoint: SQS,
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
});
const duplicate = JSON.stringify({ crawl_id: started.body.crawl_id, cep: '01001000' });
for (const MessageBody of [duplicate, duplicate, duplicate, 'isto não é JSON']) {
  await sqs.send(
    new SendMessageCommand({ QueueUrl: `${SQS}/000000000000/cep-queue`, MessageBody })
  );
}

const deadline = Date.now() + TIMEOUT_MS;
let crawl;
do {
  await sleep(500);
  crawl = (await get(url)).body;
} while (crawl.status !== 'finished' && Date.now() < deadline);
await sleep(1000); // tempo para um webhook repetido aparecer

const { status, total, processed, success, error } = crawl;
console.log('      crawl:', JSON.stringify({ status, total, processed, success, error }));

const results = (await get(`${url}/results?limit=100`)).body;
const { hits, webhooks } = (await get(`${STUB}/state`)).body;
const byCep = Object.fromEntries((results.data ?? []).map((r) => [r.cep, r]));
const received = webhooks.filter((w) => w.crawl_id === started.body.crawl_id);

check('crawl termina', () => assert.equal(status, 'finished'));
check('contadores: 16 sucessos e 4 erros em 20', () =>
  assert.deepEqual({ processed, success, error }, { processed: 20, success: 16, error: 4 })
);
check('um resultado por CEP, em ordem', () =>
  assert.deepEqual(
    results.data.map((r) => r.cep),
    Array.from({ length: 20 }, (_, i) => `010010${String(i).padStart(2, '0')}`)
  )
);
check('CEP inexistente vira erro', () => assert.equal(byCep['01001009']?.status, 'error'));
check('falha temporária se recupera', () => {
  assert.equal(byCep['01001007']?.status, 'success');
  assert.equal(hits['01001007'], 2);
});
check('falha definitiva é registrada com o motivo', () => {
  assert.equal(byCep['01001008']?.status, 'error');
  assert.match(byCep['01001008'].error_message, /500/);
});
check('webhook chega exatamente uma vez', () => assert.equal(received.length, 1));

process.exit(failures ? 1 : 0);
