import { describe, expect, it } from 'vitest';
import {
  decryptSensitive,
  encryptSensitive,
  generateSessionToken,
  hashPassword,
  hashToken,
  hmacSensitive,
  normalizeCpf,
  verifyPassword,
} from '../src/services/cryptoService.js';

describe('cryptoService — testes unitários', () => {
  describe('normalizeCpf', () => {
    it('remove pontos, traços, espaços e letras', () => {
      expect(normalizeCpf('123.456.789-01')).toBe('12345678901');
      expect(normalizeCpf(' 000.111.222-33 abc ')).toBe('00011122233');
      expect(normalizeCpf('')).toBe('');
    });
  });

  describe('hashPassword & verifyPassword', () => {
    it('gera hashes diferentes com salt aleatório para a mesma senha e valida corretamente', () => {
      const h1 = hashPassword('segredo123');
      const h2 = hashPassword('segredo123');
      expect(h1).not.toBe(h2);
      expect(h1.split(':')).toHaveLength(2);
      expect(verifyPassword('segredo123', h1)).toBe(true);
      expect(verifyPassword('segredo123', h2)).toBe(true);
    });

    it('rejeita senha incorreta ou hash malformado', () => {
      const h = hashPassword('correta');
      expect(verifyPassword('errada', h)).toBe(false);
      expect(verifyPassword('correta', '')).toBe(false);
      expect(verifyPassword('correta', 'sem-dois-pontos')).toBe(false);
      expect(verifyPassword('correta', 'salt:abcd')).toBe(false);
    });
  });

  describe('encryptSensitive & decryptSensitive', () => {
    it('criptografa com IV aleatório (AES-256-GCM) e descriptografa preservando UTF-8', () => {
      const plain = '12345678901-João';
      const c1 = encryptSensitive(plain);
      const c2 = encryptSensitive(plain);
      expect(c1).not.toBe(c2);
      expect(c1.split(':')).toHaveLength(3);
      expect(decryptSensitive(c1)).toBe(plain);
      expect(decryptSensitive(c2)).toBe(plain);
    });

    it('retorna string vazia para payload inválido', () => {
      expect(decryptSensitive('')).toBe('');
      expect(decryptSensitive('invalido')).toBe('');
    });
  });

  describe('hmacSensitive', () => {
    it('é determinístico para o mesmo valor e distinto para valores diferentes', () => {
      expect(hmacSensitive('12345678901')).toBe(hmacSensitive('12345678901'));
      expect(hmacSensitive('12345678901')).not.toBe(hmacSensitive('12345678902'));
      expect(hmacSensitive('abc')).toHaveLength(64);
    });
  });

  describe('generateSessionToken & hashToken', () => {
    it('gera tokens únicos de 64 chars hex compatíveis com hashToken', () => {
      const t1 = generateSessionToken();
      const t2 = generateSessionToken();
      expect(t1.raw).toHaveLength(64);
      expect(t1.hash).toHaveLength(64);
      expect(t1.raw).not.toBe(t2.raw);
      expect(hashToken(t1.raw)).toBe(t1.hash);
    });
  });
});
