import { MongoClient, Db } from 'mongodb';
import logger from '../utils/logger';

let client: MongoClient | null = null;
let db: Db | null = null;

export const connectToDatabase = async (): Promise<Db> => {
  if (db) {
    return db;
  }

  const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/cep_crawler';

  try {
    client = await MongoClient.connect(mongoUri);
    db = client.db();

    logger.info('Conectado ao MongoDB com sucesso');

    // Criar índices
    await createIndexes(db);

    return db;
  } catch (error) {
    logger.error({ err: error }, 'Erro ao conectar ao MongoDB');
    throw error;
  }
};

export const closeDatabase = async (): Promise<void> => {
  await client?.close();
  client = null;
  db = null;
};

const createIndexes = async (database: Db) => {
  await database.collection('crawls').createIndexes([{ key: { created_at: -1 } }]);

  await database.collection('cep_results').createIndexes([
    // Garante um resultado por CEP mesmo quando a fila entrega a mensagem duas vezes
    { key: { crawl_id: 1, cep: 1 }, unique: true },
    // Cobre a contagem por status que alimenta os contadores do crawl
    { key: { crawl_id: 1, status: 1 } },
  ]);
};

export const getDatabase = (): Db => {
  if (!db) {
    throw new Error('Database não inicializado. Execute connectToDatabase() primeiro.');
  }
  return db;
};
