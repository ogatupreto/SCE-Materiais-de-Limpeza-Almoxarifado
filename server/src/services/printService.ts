import pdfToPrinter from 'pdf-to-printer';

export async function listWindowsPrinters(): Promise<Array<{ name: string; isDefault: boolean }>> {
  try {
    const [printers, def] = await Promise.all([
      pdfToPrinter.getPrinters(),
      pdfToPrinter.getDefaultPrinter().catch(() => null),
    ]);
    return printers.map((p) => ({
      name: p.name,
      isDefault: def ? p.name === def.name : false,
    }));
  } catch {
    return [];
  }
}

export async function printPdfOnWindows(pdfPath: string, printerName?: string): Promise<string> {
  const options: Record<string, string> = {};
  if (printerName && printerName.trim()) {
    options.printer = printerName.trim();
  }
  await pdfToPrinter.print(pdfPath, options);
  if (options.printer) return options.printer;
  try {
    const def = await pdfToPrinter.getDefaultPrinter();
    return def?.name || 'Impressora Padrão do Windows';
  } catch {
    return 'Impressora Padrão do Windows';
  }
}
