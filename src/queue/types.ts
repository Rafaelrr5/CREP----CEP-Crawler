export interface CepMessage {
  crawl_id: string;
  cep: string;
}

export const createCepMessage = (crawlId: string, cep: string): CepMessage => ({
  crawl_id: crawlId,
  cep,
});

/** Devolve null se o corpo não for uma mensagem de CEP. */
export const parseCepMessage = (messageBody: string | undefined): CepMessage | null => {
  try {
    const body = JSON.parse(messageBody ?? '');
    return typeof body?.crawl_id === 'string' && typeof body?.cep === 'string' ? body : null;
  } catch {
    return null;
  }
};
