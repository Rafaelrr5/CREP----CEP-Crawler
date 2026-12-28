# Cep Crawler: CREP

[![CI](https://github.com/Rafaelrr5/Cep-Crawler-CREP/actions/workflows/ci.yml/badge.svg)](https://github.com/Rafaelrr5/Cep-Crawler-CREP/actions/workflows/ci.yml)

API que recebe um intervalo de CEPs (até 10.000), consulta cada um no [ViaCEP](https://viacep.com.br) em segundo plano e guarda os resultados. A resposta sai na hora, com um `crawl_id` para acompanhar o progresso.

Node.js, TypeScript, Express, MongoDB, Redis e ElasticMQ (fila compatível com o Amazon SQS).

```mermaid
flowchart LR
  C[Cliente] -->|POST /cep/crawl| API
  API -->|cria o crawl| M[(MongoDB)]
  API -->|1 mensagem por CEP| Q[[cep-queue]]
  Q --> W[worker x2]
  W <-->|cache| R[(Redis)]
  W -->|10 req/s cada| V[ViaCEP]
  W -->|resultado| M
  Q -->|após 3 falhas| D[[cep-queue-dlq]]
  D --> WD[worker-dlq]
  WD -->|resultado ou erro final| M
  W -.->|ao terminar| H[Webhook]
  WD -.-> H
```

## Como rodar

Precisa só do Docker:

```bash
docker compose up --build --wait

curl -X POST http://localhost:3000/cep/crawl \
  -H 'Content-Type: application/json' \
  -d '{"cep_start": "01001000", "cep_end": "01001009"}'
# {"crawl_id":"1da22b14-...","status":"pending","total":10}

curl http://localhost:3000/cep/crawl/<crawl_id>
# {"status":"finished","total":10,"processed":10,"success":2,"error":8,...}
```

A maioria dos números entre dois CEPs não existe. Eles aparecem como `error`, com a mensagem `CEP não encontrado`.

## API

| Rota | O que faz |
|---|---|
| `POST /cep/crawl` | Inicia um crawl. Corpo: `cep_start` e `cep_end`, como texto. Responde 202 |
| `GET /cep/crawl/:crawl_id` | Status (`pending`, `running`, `finished`, `failed`) e contadores |
| `GET /cep/crawl/:crawl_id/results?page=1&limit=50` | Resultados em ordem de CEP, até 100 por página |
| `GET /cep/dashboard/summary` | Totais gerais e os últimos 10 crawls |
| `GET /health` | Situação do MongoDB e da fila (503 se algum falhar) |
| `GET /metrics` | Métricas no formato Prometheus |

Com `WEBHOOK_URLS` definida (separe por vírgula), cada URL recebe um POST `crawl.finished` quando o crawl termina.

## Decisões

**Mensagem repetida não conta em dobro.** O SQS pode entregar a mesma mensagem mais de uma vez. Um índice único em `(crawl_id, cep)` impede o segundo resultado, e os contadores vêm da contagem dos resultados gravados, em vez de somar 1 a cada mensagem. Custa duas contagens por CEP, cobertas por índice e limitadas a 10.000 entradas.

**Todo crawl enfileirado chega ao fim.** Quando o ViaCEP falha, o worker devolve a mensagem para a fila com espera de 1s, 2s e 4s. Depois da terceira falha ela vai para a DLQ, onde o `worker-dlq` tenta uma última vez e grava o erro como resultado daquele CEP.

**O encerramento é limpo.** No SIGTERM, a API termina de enfileirar e o worker termina as mensagens que já pegou.

## Testes

```bash
npm ci
npm test       # unitários
npm run e2e    # sobe tudo no Docker, com um ViaCEP falso
```

O teste ponta a ponta usa MongoDB, Redis e fila de verdade. O ViaCEP falso devolve CEPs inexistentes, falhas temporárias e falhas definitivas, e o teste ainda publica mensagens repetidas e uma corrompida. No fim, confere contadores, resultados e webhook. O CI roda os dois.

## Desenvolvimento sem Docker na aplicação

```bash
docker compose up -d mongodb elasticmq redis
cp .env.example .env
npm ci
npm run dev                              # API
npm run worker                           # worker, em outro terminal
WORKER_QUEUE_TYPE=dlq npm run worker     # worker da DLQ, em outro terminal
```

As variáveis disponíveis estão em [.env.example](.env.example).

## Limitações

- O limite de consultas ao ViaCEP vale por worker: com 2 workers, são até 20 por segundo. Ao escalar, reduza `VIACEP_RATE_LIMIT`.
- Se a API for morta à força enquanto enfileira, aquele crawl fica incompleto.
- O ElasticMQ guarda a fila em memória. Reiniciá-lo perde as mensagens pendentes, o que não acontece com o SQS.
- O webhook é enviado uma vez, sem nova tentativa se o destino estiver fora do ar.
- A API não tem autenticação.

## Licença

[MIT](LICENSE)
