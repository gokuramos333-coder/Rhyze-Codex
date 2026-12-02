import { prisma } from '@/lib/db/prisma';
import {
  certificateHeaders,
  giftCertificateDownload,
} from '@/lib/gift-certificates/download';

// Isolated document: the private fragment never reaches hosting access logs,
// third-party analytics, referrer headers, or a download query string.
export async function GET() {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download your gift certificate · Rhyze Fitness</title>
  <style>body{margin:0;background:#fff9ee;color:#2b201e;font:18px/1.5 system-ui}main{margin:12vh auto;padding:32px;max-width:32rem}h1{font:italic 42px/1.1 Georgia,serif}button{background:#30231e;color:#fff;padding:12px 24px;font:inherit;border:0;border-radius:4px}button:disabled{opacity:.5}</style></head>
  <body><main><img src="/brand/rhyze-logo-dark.png" width="94" alt="Rhyze Fitness"><h1>Your gift certificate</h1><p id="message">Save the PDF to print it or share it with your recipient.</p>
  <form method="post"><input name="token" type="hidden"><button disabled>Download PDF</button></form><noscript>Enable JavaScript or open the PDF attached to your gift confirmation email.</noscript></main>
  <script>const token=location.hash.slice(1);if(/^[A-Za-z0-9_-]{43}$/.test(token)){document.querySelector('input').value=token;document.querySelector('button').disabled=false}else{document.getElementById('message').textContent='Open the private link in the buyer’s email, or use the attached PDF.'}history.replaceState(null,'',location.pathname)</script></body></html>`,
    {
      headers: {
        ...certificateHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

export async function POST(request: Request) {
  if (Number(request.headers.get('content-length')) > 512)
    return new Response(null, { status: 400, headers: certificateHeaders });
  const token = (await request.formData().catch(() => null))?.get('token');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    return new Response('Invalid certificate link.', {
      status: 404,
      headers: certificateHeaders,
    });
  return giftCertificateDownload(prisma, { token });
}
