// Adds Google Analytics 4 to every page of the website at deploy time.
// Usage: node .github/scripts/inject-analytics.mjs <site dir> <G-XXXXXXXXXX>
// Without a valid measurement ID it changes nothing, so forks don't report
// to the project's analytics.
import fs from 'node:fs';
import path from 'node:path';

const [dir = 'site', id = ''] = process.argv.slice(2);

if (!/^G-[A-Z0-9]{4,20}$/.test(id)) {
  console.log('GA_MEASUREMENT_ID not set: skipping Google Analytics.');
  process.exit(0);
}

const snippet = `<!-- Google Analytics -->
<script async src="https://www.googletagmanager.com/gtag/js?id=${id}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${id}');
  // Events: copying the install command, and clicks to GitHub / Docker image / docs.
  document.addEventListener('click', function (e) {
    var copy = e.target.closest('[data-copy]');
    if (copy) gtag('event', 'copy_install_command');
    var a = e.target.closest('a[href]');
    if (!a || a.host === location.host) return;
    var kind = /github\\.com\\/devlover-xyz\\/wapit\\/(blob|tree)\\//.test(a.href) ? 'docs'
      : /github\\.com\\/devlover-xyz\\/wapit/.test(a.href) ? 'github'
      : /ghcr\\.io|pkgs\\/container/.test(a.href) ? 'docker' : null;
    // Other outbound links are already tracked by GA4 enhanced measurement.
    if (kind) gtag('event', 'click_' + kind, { link_url: a.href, link_text: (a.textContent || '').trim().slice(0, 80) });
  });
</script>
`;

let count = 0;
const walk = (d) => {
  for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.name.endsWith('.html')) {
      const html = fs.readFileSync(p, 'utf8');
      if (html.includes('googletagmanager.com/gtag')) continue;
      fs.writeFileSync(p, html.replace('</head>', `${snippet}</head>`));
      count++;
    }
  }
};
walk(dir);
console.log(`Google Analytics ${id} added to ${count} page(s).`);
