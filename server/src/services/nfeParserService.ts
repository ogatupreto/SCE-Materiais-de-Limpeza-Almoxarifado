import { XMLParser } from 'fast-xml-parser';

export interface ParsedNfeItem {
  codigo_xml: string;
  ean_xml: string;
  descricao_xml: string;
  unidade_xml: string;
  qtd_xml: number;
  valor_unitario_xml: number;
}

export interface ParsedNfe {
  chave_acesso: string;
  numero_nf: string;
  serie_nf: string;
  cnpj_fornecedor: string;
  nome_fornecedor: string;
  data_emissao: string;
  itens: ParsedNfeItem[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: true,
});

export function parseNfeXml(xmlContent: string): ParsedNfe {
  const doc = parser.parse(xmlContent);
  const nfeProc = doc.nfeProc || doc;
  const nfe = nfeProc.NFe || doc.NFe;
  const infNFe = nfe?.infNFe;

  if (!infNFe) {
    throw new Error('XML inválido: nó <infNFe> não encontrado.');
  }

  const rawId = String(infNFe['@_Id'] || '');
  const chaveFromId = rawId.replace(/^NFe/i, '').replace(/\D/g, '');
  const chaveFromProt = String(nfeProc?.protNFe?.infProt?.chNFe || '').replace(/\D/g, '');
  const chave_acesso = chaveFromProt.length === 44 ? chaveFromProt : chaveFromId;

  if (chave_acesso.length !== 44) {
    throw new Error('Chave de acesso de 44 dígitos não encontrada no XML da NF-e.');
  }

  const ide = infNFe.ide || {};
  const emit = infNFe.emit || {};
  const rawDet = infNFe.det;
  const detList = Array.isArray(rawDet) ? rawDet : rawDet ? [rawDet] : [];

  if (detList.length === 0) {
    throw new Error('NF-e sem itens (<det>) no XML.');
  }

  const itens: ParsedNfeItem[] = detList.map((d: Record<string, unknown>) => {
    const prod = (d.prod || {}) as Record<string, unknown>;
    const rawEan = String(prod.cEAN || '').trim();
    const ean_xml = rawEan && rawEan.toUpperCase() !== 'SEM GTIN' ? rawEan : '';
    return {
      codigo_xml: String(prod.cProd || '').trim(),
      ean_xml,
      descricao_xml: String(prod.xProd || 'Item sem descrição').trim(),
      unidade_xml: String(prod.uCom || 'UN').trim().toUpperCase(),
      qtd_xml: Number(String(prod.qCom || '0').replace(',', '.')) || 0,
      valor_unitario_xml: Number(String(prod.vUnCom || '0').replace(',', '.')) || 0,
    };
  });

  const dataRaw = String(ide.dhEmi || ide.dEmi || '');
  const data_emissao = dataRaw ? dataRaw.slice(0, 10) : new Date().toISOString().slice(0, 10);

  return {
    chave_acesso,
    numero_nf: String(ide.nNF || '').trim(),
    serie_nf: String(ide.serie || '').trim(),
    cnpj_fornecedor: String(emit.CNPJ || emit.CPF || '').replace(/\D/g, ''),
    nome_fornecedor: String(emit.xNome || emit.xFant || 'Fornecedor não informado').trim(),
    data_emissao,
    itens,
  };
}
