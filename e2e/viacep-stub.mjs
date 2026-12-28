// ViaCEP falso para o teste ponta a ponta. O último dígito do CEP define a resposta:
//   9 -> CEP inexistente ({ "erro": "true" }, igual à API real)
//   8 -> sempre 500 (falha definitiva)
//   7 -> 500 na primeira consulta, sucesso depois (falha temporária)
//   demais -> sucesso
// Também recebe o webhook, para o teste conferir quantas notificações chegaram.
import http from 'node:http';

const hits = {};
const webhooks = [];

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

http
  .createServer((req, res) => {
    if (req.url === '/state') return json(res, 200, { hits, webhooks });

    if (req.method === 'POST' && req.url === '/webhook') {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        webhooks.push(JSON.parse(raw));
        json(res, 200, {});
      });
      return;
    }

    const cep = req.url.match(/^\/ws\/(\d{8})\/json\/$/)?.[1];
    if (!cep) return json(res, 400, {});

    hits[cep] = (hits[cep] ?? 0) + 1;
    const last = cep.at(-1);
    if (last === '9') return json(res, 200, { erro: 'true' });
    if (last === '8' || (last === '7' && hits[cep] === 1)) return json(res, 500, {});
    json(res, 200, {
      cep: `${cep.slice(0, 5)}-${cep.slice(5)}`,
      localidade: 'São Paulo',
      uf: 'SP',
    });
  })
  .listen(process.env.PORT || 4000);
