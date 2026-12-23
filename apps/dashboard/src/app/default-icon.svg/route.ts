/** Nexora favicon; replaced by the uploaded one (Settings → Appearance) in the page metadata. */
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#16a36a"/><path d="M10 22V10h2.6l6.8 7.9V10H22v12h-2.6l-6.8-7.9V22z" fill="#ffffff"/></svg>`;

export const dynamic = 'force-static';

export function GET() {
  return new Response(ICON, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' } });
}
