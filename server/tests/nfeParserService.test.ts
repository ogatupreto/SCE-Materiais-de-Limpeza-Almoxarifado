import { describe, expect, it } from 'vitest';
import { parseNfeXml } from '../src/services/nfeParserService.js';

const CHAVE_A = '35261212345678000199550010000001231000001234';
const CHAVE_B = '35261299887766000155550020000004561000004567';

describe('nfeParserService — testes unitários', () => {
  it('faz parse de NF-e completa com múltiplos itens, SEM GTIN e protNFe', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <nfeProc>
      <NFe>
        <infNFe Id="NFe${CHAVE_A}">
          <ide>
            <nNF>789</nNF>
            <serie>2</serie>
            <dhEmi>2026-12-05T14:30:00-03:00</dhEmi>
          </ide>
          <emit>
            <CNPJ>12.345.678/0001-99</CNPJ>
            <xNome>Fornecedor Limpeza SA</xNome>
          </emit>
          <det nItem="1">
            <prod>
              <cProd>P01</cProd>
              <cEAN>7891234567890</cEAN>
              <xProd>Água Sanitária 5L</xProd>
              <uCom>gl</uCom>
              <qCom>10</qCom>
              <vUnCom>12,50</vUnCom>
            </prod>
          </det>
          <det nItem="2">
            <prod>
              <cProd>P02</cProd>
              <cEAN>SEM GTIN</cEAN>
              <xProd>Pano de Chão Alvejado</xProd>
              <uCom>fd</uCom>
              <qCom>3</qCom>
              <vUnCom>35.90</vUnCom>
            </prod>
          </det>
        </infNFe>
      </NFe>
      <protNFe>
        <infProt>
          <chNFe>${CHAVE_B}</chNFe>
        </infProt>
      </protNFe>
    </nfeProc>`;

    const parsed = parseNfeXml(xml);
    expect(parsed.chave_acesso).toBe(CHAVE_B);
    expect(parsed.numero_nf).toBe('789');
    expect(parsed.serie_nf).toBe('2');
    expect(parsed.cnpj_fornecedor).toBe('12345678000199');
    expect(parsed.nome_fornecedor).toBe('Fornecedor Limpeza SA');
    expect(parsed.data_emissao).toBe('2026-12-05');
    expect(parsed.itens).toHaveLength(2);
    expect(parsed.itens[0]).toEqual({
      codigo_xml: 'P01',
      ean_xml: '7891234567890',
      descricao_xml: 'Água Sanitária 5L',
      unidade_xml: 'GL',
      qtd_xml: 10,
      valor_unitario_xml: 12.5,
    });
    expect(parsed.itens[1].ean_xml).toBe('');
    expect(parsed.itens[1].unidade_xml).toBe('FD');
  });

  it('usa chave do atributo Id, dEmi, CPF e xFant quando campos principais faltam', () => {
    const xml = `<NFe>
      <infNFe Id="NFe${CHAVE_A}">
        <ide><nNF>42</nNF><dEmi>2026-11-01</dEmi></ide>
        <emit><CPF>12345678901</CPF><xFant>Comércio do Zé</xFant></emit>
        <det nItem="1">
          <prod><cProd>1</cProd><xProd>Vassoura</xProd><uCom>UN</uCom><qCom>5</qCom></prod>
        </det>
      </infNFe>
    </NFe>`;

    const parsed = parseNfeXml(xml);
    expect(parsed.chave_acesso).toBe(CHAVE_A);
    expect(parsed.cnpj_fornecedor).toBe('12345678901');
    expect(parsed.nome_fornecedor).toBe('Comércio do Zé');
    expect(parsed.data_emissao).toBe('2026-11-01');
    expect(parsed.itens).toHaveLength(1);
    expect(parsed.itens[0].valor_unitario_xml).toBe(0);
  });

  it('rejeita XML sem infNFe, sem chave de 44 dígitos ou sem itens', () => {
    expect(() => parseNfeXml('<root></root>')).toThrow(/infNFe/i);
    expect(() =>
      parseNfeXml('<NFe><infNFe Id="NFe123"><det><prod><xProd>X</xProd></prod></det></infNFe></NFe>')
    ).toThrow(/44 dígitos/i);
    expect(() => parseNfeXml(`<NFe><infNFe Id="NFe${CHAVE_A}"></infNFe></NFe>`)).toThrow(/sem itens/i);
  });
});
