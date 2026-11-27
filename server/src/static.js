// Only the `public/` folder is ever served (see app.js), so the allowlist is small:
// no dotfile, no traversal, no NUL or backslash anywhere in the path.
export const PUBLIC_ROOT = 'public';

// Clean URLs: the address bar never shows .html.
export const PAGES = {
  '/reserver': '/reserver.html',
  '/contact': '/contact.html',
  '/admin': '/admin.html',
  '/confidentialite': '/confidentialite.html',
  '/mentions-legales': '/mentions-legales.html',
};

export function isServable(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split('?')[0]); } catch { return false; }
  if (p.includes('\0') || p.includes('\\')) return false;
  return !p.split('/').some((s) => s.startsWith('.'));
}

export const rewritePath = (p) => PAGES[p.replace(/\/$/, '')] ?? p;
