import fs from 'node:fs';
import path from 'node:path';
import chokidar from 'chokidar';
import { getDb, runTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { parseNfeXml } from './nfeParserService.js';

export function importNfeXmlContent(
  xmlContent: string,
  xmlArquivoPath = '',
  usuarioId: number | null = null
): { id: number; duplicated: boolean; chave_acesso: string } {
  const parsed = parseNfeXml(xmlContent);
  const db = getDb();

  const existing = db
    .prepare('SELECT id FROM entradas WHERE chave_acesso = ?')
    .get(parsed.chave_acesso) as { id: number } | undefined;

  if (existing) {
    return { id: existing.id, duplicated: true, chave_acesso: parsed.chave_acesso };
  }

  const entradaId = runTransaction((tx) => {
    const info = tx
      .prepare(`
        INSERT INTO entradas (
          tipo, status, chave_acesso, numero_nf, serie_nf,
          cnpj_fornecedor, nome_fornecedor, data_emissao, xml_arquivo_path, usuario_id
        ) VALUES ('NFE', 'PENDENTE_CONFERENCIA', ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        parsed.chave_acesso,
        parsed.numero_nf,
        parsed.serie_nf,
        parsed.cnpj_fornecedor,
        parsed.nome_fornecedor,
        parsed.data_emissao,
        xmlArquivoPath,
        usuarioId
      );

    const id = Number(info.lastInsertRowid);
    const insertItem = tx.prepare(`
      INSERT INTO entrada_itens (
        entrada_id, produto_id, codigo_xml, ean_xml, descricao_xml,
        unidade_xml, qtd_xml, fator_conversao, qtd_conferida_xml, qtd_estoque_final, valor_unitario_xml
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of parsed.itens) {
      // 1. Tenta achar vínculo salvo (fornecedor + código XML)
      let produtoId: number | null = null;
      let fator = 1;

      if (parsed.cnpj_fornecedor && item.codigo_xml) {
        const mapped = tx
          .prepare(
            'SELECT produto_id, fator_conversao_padrao FROM fornecedor_produto_mapa WHERE cnpj_fornecedor = ? AND codigo_fornecedor_xml = ?'
          )
          .get(parsed.cnpj_fornecedor, item.codigo_xml) as
          | { produto_id: number; fator_conversao_padrao: number }
          | undefined;

        if (mapped) {
          produtoId = mapped.produto_id;
          fator = mapped.fator_conversao_padrao || 1;
        }
      }

      // 2. Fallback: tenta localizar pelo EAN no cadastro de códigos de barras
      if (!produtoId && item.ean_xml) {
        const byEan = tx
          .prepare('SELECT produto_id FROM produto_codigos_barras WHERE codigo = ? LIMIT 1')
          .get(item.ean_xml) as { produto_id: number } | undefined;
        if (byEan) {
          produtoId = byEan.produto_id;
        }
      }

      const qtdFinal = Number((item.qtd_xml * fator).toFixed(4));
      insertItem.run(
        id,
        produtoId,
        item.codigo_xml,
        item.ean_xml,
        item.descricao_xml,
        item.unidade_xml,
        item.qtd_xml,
        fator,
        item.qtd_xml,
        qtdFinal,
        item.valor_unitario_xml
      );
    }

    return id;
  });

  return { id: entradaId, duplicated: false, chave_acesso: parsed.chave_acesso };
}

export function startXmlWatcher(): () => Promise<void> {
  const watchDir = env.xmlWatchDir;
  const processedDir = env.xmlProcessedDir;
  fs.mkdirSync(watchDir, { recursive: true });
  fs.mkdirSync(processedDir, { recursive: true });

  const watcher = chokidar.watch(watchDir, {
    depth: 0,
    ignoreInitial: false,
    awaitWriteFinish: { stabilityThreshold: 800, pollInterval: 200 },
  });

  watcher.on('add', (filePath) => {
    if (!filePath.toLowerCase().endsWith('.xml')) return;
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const targetPath = path.join(processedDir, path.basename(filePath));
      const res = importNfeXmlContent(content, targetPath, null);
      fs.renameSync(filePath, targetPath);
      console.log(
        `[XML Watcher] ${res.duplicated ? 'Duplicada ignorada' : 'Importada NF-e'} #${res.id} (${res.chave_acesso})`
      );
    } catch (err) {
      console.error(`[XML Watcher] Falha ao processar ${filePath}:`, err);
    }
  });

  return async () => {
    await watcher.close();
  };
}
