import { Window } from 'happy-dom';

const text = node => node.textContent.replace(/\s+/g, ' ').trim();

function listMarkdown(list) {
  const ordered = list.matches('ol');
  return Array.from(list.children, (item, index) => {
    const marker = ordered ? `${index + 1}. ` : '- ';
    return marker + text(item);
  }).join('\n');
}

function tableMarkdown(table) {
  const rows = Array.from(table.querySelectorAll('tr'), row =>
    Array.from(row.children, cell => text(cell).replaceAll('|', '\\|')));
  if (!rows.length) return '';
  rows.splice(1, 0, rows[0].map(() => '---'));
  return rows.map(cells => `| ${cells.join(' | ')} |`).join('\n');
}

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
    main.querySelectorAll('script, style, form, button, dialog, template, .terminal, .kicker, .hero-kicker, .shot, svg, [hidden], [aria-hidden="true"]')
      .forEach(el => el.remove());
    main.querySelectorAll('br').forEach(el => el.replaceWith(' '));
    main.querySelectorAll('dt > span').forEach(el => el.after(': '));
    for (const link of main.querySelectorAll('a[href]')) {
      const url = new URL(link.getAttribute('href'), canonical);
      if (url.origin === new URL(canonical).origin && /^\/(login|app|auth|api|setup)(\/|$)/.test(url.pathname)) {
        link.remove();
        continue;
      }
      const label = link.querySelector('img')?.alt || text(link);
      if (label) link.textContent = `[${label}](${url.href})`;
    }
    // A list item can contain headings, paragraphs and links. Emit only the
    // outer block, separating its text even when Astro removes whitespace.
    const editorial = 'h1,h2,h3,h4,p,dt,dd,summary,figcaption,a[href],ol,ul,table';
    main.querySelectorAll('li :is(h3,p,strong), figcaption > span').forEach(el => el.after(' '));
    for (const el of main.querySelectorAll(editorial)) {
      if (el.parentElement.closest(editorial)) continue;
      if (el.matches('ol,ul')) {
        blocks.push(listMarkdown(el));
      } else if (el.matches('table')) {
        blocks.push(tableMarkdown(el));
      } else {
        const label = text(el);
        if (!label) continue;
        const prefix = el.matches('h1,h2') ? '## ' : el.matches('h3,h4,dt,summary') ? '### ' : '';
        const source = el.matches('h1,h2') ? el.closest('header[id],.section-head[id],section[id]')
          : el.matches('h3') ? el.closest('.section-head[id]')
          : el.matches('summary') && el.nextElementSibling?.id ? el.nextElementSibling : null;
        blocks.push(prefix + (source ? `[${label}](${canonical}#${source.id})` : label));
      }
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
