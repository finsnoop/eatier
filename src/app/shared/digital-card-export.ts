import QRCode from 'qrcode';

/**
 * Local QR generation and real card export (SVG / PNG / print-to-PDF).
 * Replaces a third-party QR service (which received every profile URL) and download
 * buttons that only clicked a fake "#" link.
 */
export interface CardContent {
  title: string;
  subtitle?: string;
  lines: string[];
  url: string;
  primary: string;
  secondary: string;
  includeQr: boolean;
}

const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const safeColor = (c: string, fallback: string) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : fallback);

export async function qrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
}

export async function buildCardSvg(c: CardContent): Promise<string> {
  const W = 1050, H = 600; // 3.5" x 2" business card at 300 dpi
  const primary = safeColor(c.primary, '#415f77');
  const secondary = safeColor(c.secondary, '#648299');
  const qr = c.includeQr ? await QRCode.toString(c.url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1d2b36', light: '#ffffff' } }) : '';
  const qrInner = qr.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  const qrViewBox = (/viewBox="([^"]+)"/.exec(qr) || [])[1] || '0 0 33 33';
  const lines = c.lines.filter(Boolean).slice(0, 5)
    .map((l, i) => `<text x="70" y="${300 + i * 46}" font-size="30" fill="#ffffff" opacity="0.92" font-family="Inter, Arial, sans-serif">${esc(l)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${primary}"/><stop offset="1" stop-color="${secondary}"/></linearGradient></defs>
  <rect width="${W}" height="${H}" rx="36" fill="url(#g)"/>
  <text x="70" y="150" font-size="64" font-weight="700" fill="#ffffff" font-family="'Playfair Display', Georgia, serif">${esc(c.title)}</text>
  ${c.subtitle ? `<text x="70" y="210" font-size="32" fill="#ffffff" opacity="0.85" font-family="Inter, Arial, sans-serif">${esc(c.subtitle)}</text>` : ''}
  ${lines}
  ${c.includeQr ? `<rect x="${W - 330}" y="140" width="260" height="260" rx="18" fill="#ffffff"/>
  <svg x="${W - 315}" y="155" width="230" height="230" viewBox="${qrViewBox}">${qrInner}</svg>
  <text x="${W - 200}" y="440" text-anchor="middle" font-size="22" fill="#ffffff" opacity="0.85" font-family="Inter, Arial, sans-serif">Scan to visit</text>` : ''}
</svg>`;
}

function save(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportCard(c: CardContent, format: 'svg' | 'png' | 'pdf', baseName: string): Promise<void> {
  const svg = await buildCardSvg(c);
  const name = (baseName || 'digital-card').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'digital-card';
  if (format === 'svg') {
    save(new Blob([svg], { type: 'image/svg+xml' }), `${name}.svg`);
    return;
  }
  if (format === 'png') {
    const img = new Image();
    const src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('render failed')); img.src = src; });
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    URL.revokeObjectURL(src);
    const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/png'));
    if (!blob) throw new Error('render failed');
    save(blob, `${name}.png`);
    return;
  }
  // PDF: open a print-ready page; the browser's "Save as PDF" produces the file
  const w = window.open('', '_blank', 'width=900,height=650');
  if (!w) throw new Error('Allow pop-ups to save as PDF');
  w.document.write(`<!doctype html><title>${esc(name)}</title><style>@page{size:3.5in 2in;margin:0}body{margin:0}svg{width:3.5in;height:2in}</style>${svg}<script>setTimeout(()=>{print()},300)<\/script>`);
  w.document.close();
}
