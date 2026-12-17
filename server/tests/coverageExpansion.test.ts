import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-cov-exp-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.USE_HTTPS = 'false';

vi.mock('pdf-to-printer', () => ({
  default: {
    getPrinters: vi.fn(async () => [{ name: 'HP LaserJet' }, { name: 'EPSON Almox' }]),
    getDefaultPrinter: vi.fn(async () => ({ name: 'HP LaserJet' })),
    print: vi.fn(async () => undefined),
  },
}));

const pdfToPrinterMod = await import('pdf-to-printer');
const { createApp } = await import('../src/app.js');
const { closeDb, getDb } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { listWindowsPrinters, printPdfOnWindows } = await import('../src/services/printService.js');
const { cellToString, parseActiveFlag, parseExcelNumber, parseOptionalId } = await import(
  '../src/services/excelCellUtils.js'
);
const { normalizeDateCell, parseEntregasXlsx } = await import('../src/services/excelImportService.js');
const { buildExcelBuffer } = await import('../src/services/excelReportService.js');
const { rateLimit } = await import('../src/middleware/rateLimit.js');

const app = createApp();

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Expansão de Cobertura — Serviços, Rotas e Bordas', () => {
  it('printService lista impressoras, imprime com nome explícito/padrão e trata erros sem quebrar', async () => {
    const printers = await listWindowsPrinters();
    expect(printers).toEqual([
      { name: 'HP LaserJet', isDefault: true },
      { name: 'EPSON Almox', isDefault: false },
    ]);

    expect(await printPdfOnWindows('/tmp/a.pdf', 'EPSON Almox')).toBe('EPSON Almox');
    expect(await printPdfOnWindows('/tmp/a.pdf')).toBe('HP LaserJet');

    vi.mocked(pdfToPrinterMod.default.getDefaultPrinter).mockRejectedValueOnce(new Error('sem padrão'));
    expect(await printPdfOnWindows('/tmp/a.pdf')).toBe('Impressora Padrão do Windows');

    vi.mocked(pdfToPrinterMod.default.getPrinters).mockRejectedValueOnce(new Error('spooler off'));
    expect(await listWindowsPrinters()).toEqual([]);
  });

  it('excelCellUtils e parseEntregasXlsx cobrem tipos de células, datas BR/ISO, avisos e erros de cabeçalho', async () => {
    expect(cellToString(null)).toBe('');
    expect(cellToString(new Date('2026-05-10T12:00:00Z'))).toBe('2026-05-10');
    expect(cellToString({ text: '  abc  ' })).toBe('abc');
    expect(cellToString({ result: 42 })).toBe('42');
    expect(cellToString({ richText: [{ text: 'A' }, { text: 'B' }] })).toBe('AB');

    expect(parseExcelNumber('12,5')).toBe(12.5);
    expect(parseExcelNumber('abc')).toBe(0);
    expect(parseOptionalId('#15')).toBe(15);
    expect(parseOptionalId('0')).toBeNull();
    expect(parseActiveFlag('INATIVO')).toBe(false);
    expect(parseActiveFlag('ATIVO')).toBe(true);
    expect(parseActiveFlag('')).toBe(true);

    expect(normalizeDateCell(new Date('2026-03-15T00:00:00Z'))).toBe('2026-03-15');
    expect(normalizeDateCell('2026-03-15')).toBe('2026-03-15');
    expect(normalizeDateCell('15/03/2026')).toBe('2026-03-15');
    expect(normalizeDateCell('')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(normalizeDateCell('invalido')).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const validBuf = await buildExcelBuffer({
      sheetName: 'Entregas',
      title: 'Relatório',
      subtitle: 'Teste',
      columns: [
        { header: 'Pedido #', key: 'pedido', width: 10 },
        { header: 'Data', key: 'data', width: 12 },
        { header: 'Status', key: 'status', width: 15 },
        { header: 'Posto de Serviço', key: 'posto', width: 20 },
        { header: 'Material', key: 'material', width: 20 },
        { header: 'Unidade', key: 'un', width: 8 },
        { header: 'Quantidade', key: 'qtd', width: 10 },
      ],
      rows: [
        { pedido: '#10', data: '15/03/2026', status: 'ENTREGUE', posto: 'Base 1', material: 'Sabão', un: 'UN', qtd: 5 },
        { pedido: '#11', data: '2026-03-16', status: 'DESCONHECIDO', posto: '', material: 'Pano', un: 'UN', qtd: 0 },
      ],
    });

    const parsed = await parseEntregasXlsx(validBuf);
    expect(parsed.itens).toHaveLength(2);
    expect(parsed.itens[0].data_entrega).toBe('2026-03-15');
    expect(parsed.itens[1].status_entrega).toBe('ENTREGUE');
    expect(parsed.avisos).toHaveLength(1);

    // Cabeçalho inválido
    const badHeaderBuf = await buildExcelBuffer({
      sheetName: 'Invalida',
      title: 'T',
      subtitle: 'S',
      columns: [{ header: 'Coluna X', key: 'x', width: 10 }],
      rows: [{ x: 'valor' }],
    });
    await expect(parseEntregasXlsx(badHeaderBuf)).rejects.toThrow(/Cabeçalho não reconhecido/i);
  });

  it('users.routes, settings.routes, tiposMaterial.routes e entradas.routes cobrem fluxos completos e erros 400/404/409', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    // Users: criar, listar com CPF mascarado, duplicidade 409, editar, ID inválido, 404
    const u1 = await admin.post('/api/users').send({
      nome: 'Colaborador Um',
      tier: 'USUARIO',
      nick: 'colab1',
      cpf: '12345678901',
      data_nascimento: '1990-05-05',
      senha: 'user123',
    });
    expect(u1.status).toBe(201);
    const uid = u1.body.id;

    // CPF duplicado -> 409
    expect(
      (
        await admin.post('/api/users').send({
          nome: 'Dup',
          tier: 'USUARIO',
          nick: 'colab_dup',
          cpf: '12345678901',
          data_nascimento: '1990-05-05',
          senha: 'user123',
        })
      ).status
    ).toBe(409);

    const listUsers = await admin.get('/api/users');
    expect(listUsers.status).toBe(200);
    const foundUser = listUsers.body.find((u: { id: number }) => u.id === uid);
    expect(foundUser.cpf_mascarado).toBe('123.***.***-01');

    expect(
      (
        await admin.put(`/api/users/${uid}`).send({
          nome: 'Colaborador Um Editado',
          nick: 'colab1_edit',
          cpf: '10987654321',
          data_nascimento: '1991-06-06',
        })
      ).status
    ).toBe(200);
    expect((await admin.put('/api/users/abc').send({ nome: 'Valido' })).status).toBe(400);
    expect((await admin.put('/api/users/99999').send({ nome: 'Inexistente' })).status).toBe(404);
    expect((await admin.post('/api/users/99999/reset-password').send({ nova_senha: 'abc123' })).status).toBe(404);

    // Settings: logo válido PNG, logo inválido, path traversal 400, printers Admin, ca-cert 404/200
    const pngBuf = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 16, g: 185, b: 129, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const logoOk = await admin.post('/api/settings/logo').attach('logo', pngBuf, {
      filename: 'logo.png',
      contentType: 'image/png',
    });
    expect(logoOk.status).toBe(200);
    expect(logoOk.body.logo_path).toMatch(/^\/uploads\/logos\/logo-/);

    const logoBad = await admin.post('/api/settings/logo').attach('logo', Buffer.from('not-img'), {
      filename: 'evil.txt',
      contentType: 'text/plain',
    });
    expect(logoBad.status).toBe(400);

    expect((await admin.put('/api/settings').send({ pasta_pdf: '..\\secret' })).status).toBe(400);
    expect((await admin.get('/api/settings/printers')).status).toBe(200);

    // ca-cert ausente -> 404; presente -> 200
    expect((await admin.get('/api/settings/ca-cert')).status).toBe(404);
    fs.mkdirSync(path.dirname(env.caCrtPath), { recursive: true });
    fs.writeFileSync(env.caCrtPath, 'FAKE-CA-CERT');
    expect((await admin.get('/api/settings/ca-cert')).status).toBe(200);

    // Tipos Material: erros 400/404/409
    const t1 = (await admin.post('/api/tipos-material').send({ nome: 'Tipo Alpha', estoque_minimo: 5 })).body.id;
    const t2 = (await admin.post('/api/tipos-material').send({ nome: 'Tipo Beta', estoque_minimo: 5 })).body.id;
    expect((await admin.put(`/api/tipos-material/${t2}`).send({ nome: 'Tipo Alpha' })).status).toBe(409);
    expect((await admin.put('/api/tipos-material/99999').send({ nome: 'Inexistente' })).status).toBe(404);
    expect((await admin.delete('/api/tipos-material/99999')).status).toBe(404);
    expect((await admin.put(`/api/tipos-material/${t1}`).send({ ativo: true })).status).toBe(200);

    // Entradas: criar entrada manual e excluir (estornando estoque), além de chave inexistente 404
    const pId = (await admin.post('/api/products').send({ nome: 'Prod Estorno', unidade_padrao: 'UN' })).body.id;
    const entId = (
      await admin.post('/api/entradas/manual').send({
        nome_fornecedor: 'Fornecedor Estorno',
        itens: [{ produto_id: pId, quantidade: 7 }],
      })
    ).body.id;
    expect((await admin.get('/api/entradas/chave/99999999999999999999999999999999999999999999')).status).toBe(404);
    const delEnt = await admin.delete(`/api/entradas/${entId}`).send({ motivo_revisao: 'Lançamento duplicado' });
    expect(delEnt.status).toBe(200);
    const prodsAfter = (await admin.get('/api/products')).body as Array<{ id: number; estoque_atual: number }>;
    expect(prodsAfter.find((p) => p.id === pId)?.estoque_atual).toBe(0);
  });

  it('rateLimit bloqueia com 429 ao exceder o limite configurado', () => {
    const mw = rateLimit(2, 60_000);
    let status = 200;
    const req = { ip: '10.0.0.99', path: '/test-rl' } as never;
    const res = {
      status: (code: number) => {
        status = code;
        return { json: () => undefined };
      },
    } as never;
    let passed = 0;
    const next = () => {
      passed += 1;
    };

    mw(req, res, next);
    mw(req, res, next);
    mw(req, res, next);
    expect(passed).toBe(2);
    expect(status).toBe(429);
  });
});
