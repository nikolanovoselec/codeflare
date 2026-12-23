import { Window } from 'happy-dom';

// Read only the two prerendered public documents, never the SPA, sign-in or a directory glob.
function markdown(html, canonical) {
  const window = new Window({ settings: {
    disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true,
  } });
  try {
    const doc = new window.DOMParser().parseFromString(html, 'text/html');
    const main = doc.querySelector('main');
    if (!main || doc.querySelector('link[rel="canonical"]')?.getAttribute('href') !== canonical ||
        doc.querySelector('meta[name="robots"]')?.content.includes('noindex')) {
      throw new Error(`Missing public page for ${canonical}`);
    }
    const blocks = [`# ${doc.title}`, `[Source](${canonical})`, doc.querySelector('meta[name="description"]').content];
    // Keep the editorial text and links, not animated sample sessions or form controls.
    main.querySelectorAll('script, style, form, .terminal, .kicker, svg, [aria-hidden="true"]').forEach(el => el.remove());
    main.querySelectorAll('br').forEach(el => el.replaceWith(' '));
    main.querySelectorAll('template').forEach(el => el.remove());
    main.querySelectorAll('dt > span').forEach(el => el.after(': '));
    for (const link of main.querySelectorAll('a[href]')) {
      const label = link.querySelector('img')?.alt || link.textContent.trim();
      if (label) link.textContent = `[${label}](${new URL(link.getAttribute('href'), canonical).href})`;
    }
    for (const el of main.querySelectorAll('h1,h2,h3,h4,p,dt,dd,summary,figcaption,a[href]')) {
      if (el.matches('a') && el.closest('p,figcaption,dd,h2,h3')) continue;
      const text = el.textContent.replace(/\s+/g, ' ').trim();
      const prefix = el.matches('h1,h2') ? '## ' : el.matches('h3,h4,dt,summary') ? '### ' : '';
      if (text) blocks.push(prefix + text);
    }
    return blocks.join('\n\n') + '\n';
  } finally {
    window.close();
  }
}

export function publicDocuments(homeHtml, privacyHtml) {
  const home = markdown(homeHtml, 'https://codeflare.ch/');
  const privacy = markdown(privacyHtml, 'https://codeflare.ch/landing/privacy/');
  return { 'index.md': home, 'landing/privacy/index.md': privacy, 'llms-full.txt': `${home}\n${privacy}` };
}
