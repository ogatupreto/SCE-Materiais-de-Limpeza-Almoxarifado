import React, { useEffect, useState } from 'react';
import { DatabaseBackup, Download, Save } from 'lucide-react';
import { apiFetch } from '../lib/api';

export function SettingsPage() {
  const [cfg, setCfg] = useState<Record<string, string>>({});
  const [printers, setPrinters] = useState<Array<{ name: string; isDefault: boolean }>>([]);
  const [hasCa, setHasCa] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void apiFetch<Record<string, unknown>>('/api/settings').then((d) => {
      setHasCa(Boolean(d.has_ca_cert));
      const strMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(d)) {
        if (typeof v === 'string') strMap[k] = v;
      }
      setCfg(strMap);
    });
    void apiFetch<{ printers: Array<{ name: string; isDefault: boolean }> }>('/api/settings/printers')
      .then((d) => setPrinters(d.printers))
      .catch(() => {});
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/api/settings', { method: 'PUT', body: JSON.stringify(cfg) });
    setMsg('Configurações salvas com sucesso!');
  }

  async function handleBackup() {
    const res = await apiFetch<{ file: string }>('/api/settings/backup', { method: 'POST' });
    setMsg(`Backup SQLite criado: ${res.file}`);
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Configurações do Sistema</h2>
        <p className="text-sm text-slate-500">Impressora do Windows, pastas de XML/PDF, cabeçalho dos relatórios e backup.</p>
      </div>

      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}

      <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Nome da Empresa / Almoxarifado</label>
            <input
              value={cfg.empresa_nome || ''}
              onChange={(e) => setCfg({ ...cfg, empresa_nome: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Subtítulo do Relatório</label>
            <input
              value={cfg.empresa_subtitulo || ''}
              onChange={(e) => setCfg({ ...cfg, empresa_subtitulo: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Impressora Padrão (Windows)</label>
            <select
              value={cfg.impressora_padrao || ''}
              onChange={(e) => setCfg({ ...cfg, impressora_padrao: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Usar impressora padrão do Windows</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} {p.isDefault ? '(Padrão SO)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Pasta dos PDFs Salvos</label>
            <input
              value={cfg.pasta_pdf || ''}
              onChange={(e) => setCfg({ ...cfg, pasta_pdf: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>
        </div>
        <button
          type="submit"
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          <Save className="h-4 w-4" /> Salvar Configurações
        </button>
      </form>

      <div className="flex flex-wrap gap-3">
        <button
          onClick={() => void handleBackup()}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
        >
          <DatabaseBackup className="h-4 w-4" /> Gerar Backup SQLite Agora
        </button>
        {hasCa && (
          <a
            href="/api/settings/ca-cert"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-4 w-4" /> Baixar Certificado HTTPS (CA) para Celulares
          </a>
        )}
      </div>
    </div>
  );
}
