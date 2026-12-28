import axios from 'axios';
import Redis from 'ioredis';
import { ViaCepService } from './ViaCepService';
import getRedisClient from '../config/redis';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

jest.mock('../config/redis');
const mockedRedis = getRedisClient as jest.MockedFunction<typeof getRedisClient>;

describe('ViaCepService', () => {
  let service: ViaCepService;

  beforeEach(() => {
    service = new ViaCepService();
    jest.clearAllMocks();
    mockedRedis.mockReturnValue(null);
  });

  it('should return data for a valid CEP', async () => {
    const mockData = {
      cep: '01001-000',
      logradouro: 'Praça da Sé',
      complemento: 'lado ímpar',
      bairro: 'Sé',
      localidade: 'São Paulo',
      uf: 'SP',
      ibge: '3550308',
      gia: '1004',
      ddd: '11',
      siafi: '7107',
    };

    mockedAxios.get.mockResolvedValueOnce({ data: mockData });

    const result = await service.consultarCep('01001000');
    expect(result).toEqual(mockData);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      expect.stringContaining('/01001000/json/'),
      expect.any(Object)
    );
  });

  it.each([true, 'true'])('should return null if CEP does not exist (erro: %p)', async (erro) => {
    mockedAxios.get.mockResolvedValueOnce({ data: { erro } });

    const result = await service.consultarCep('99999999');
    expect(result).toBeNull();
  });

  it('should throw error for invalid CEP format', async () => {
    await expect(service.consultarCep('123')).rejects.toThrow('CEP inválido: 123');
  });

  it('should handle network errors', async () => {
    mockedAxios.get.mockRejectedValueOnce(new Error('Network Error'));
    mockedAxios.isAxiosError.mockReturnValue(true);

    await expect(service.consultarCep('01001000')).rejects.toThrow(
      'Erro ao consultar ViaCEP: Network Error'
    );
  });

  it('should use cache when available', async () => {
    const mockRedis = {
      get: jest.fn().mockResolvedValue(JSON.stringify({ cep: '01001-000' })),
      set: jest.fn(),
    };
    mockedRedis.mockReturnValue(mockRedis as unknown as Redis);

    const result = await service.consultarCep('01001000');

    expect(result).toEqual({ cep: '01001-000' });
    expect(mockRedis.get).toHaveBeenCalled();
    expect(mockRedis.set).not.toHaveBeenCalled();
  });

  it('should write to cache on success', async () => {
    const mockRedis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
    };
    mockedRedis.mockReturnValue(mockRedis as unknown as Redis);

    const mockData = { cep: '01001-000' };
    mockedAxios.get.mockResolvedValueOnce({ data: mockData });

    const result = await service.consultarCep('01001000');

    expect(result).toEqual(mockData);
    expect(mockRedis.set).toHaveBeenCalled();
  });
});
