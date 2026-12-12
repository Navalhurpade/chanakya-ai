const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  try {
    const normalizedHtml = fs.readFileSync(
      path.join(__dirname, '.tmp-NORMALIZED.html.fragment'),
      'utf8',
    );
    const rawHtml = fs.readFileSync(
      path.join(__dirname, '.tmp-RAW.html.fragment'),
      'utf8',
    );

    const variants = [
      ['current-normalized', normalizedHtml, ''],
      ['normalized-noPreWrap', normalizedHtml, '.markdown-content, .markdown-content p, .assistant-text { white-space: normal !important; }'],
      ['raw-noPreWrap', rawHtml, '.markdown-content, .markdown-content p, .assistant-text { white-space: normal !important; }'],
    ];

    for (const [name, fragment, extraCss] of variants) {
      const html = `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="file:///${path.join(__dirname, 'src', 'index.css').replace(/\\/g, '/')}"><style>${extraCss}</style></head><body style="height:auto;overflow:visible"><div id="app"><div class="message-content"><section class="agent-summary"><div class="markdown-content assistant-text" id="md">${fragment}</div></section></div></div></body></html>`;
      const file = path.join(__dirname, `.tmp-${name}.html`);
      fs.writeFileSync(file, html);
      const win = new BrowserWindow({ show: false, width: 1200, height: 900 });
      await win.loadFile(file);
      const result = await win.webContents.executeJavaScript(`(() => {
        const md = document.getElementById('md');
        const probe = (sel) => [...md.querySelectorAll(sel)].map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { text: el.textContent.trim().slice(0, 28), top: Math.round(r.top), height: Math.round(r.height), mt: cs.marginTop, mb: cs.marginBottom, lh: cs.lineHeight };
        });
        return { mdHeight: Math.round(md.getBoundingClientRect().height), paragraphGap: (() => { const ps = [...md.querySelectorAll('p')]; if (ps.length < 2) return null; const a = ps[0].getBoundingClientRect(); const b = ps[1].getBoundingClientRect(); return Math.round(b.top - a.bottom); })(), items: probe('li'), nestedLists: probe('ul') };
      })()`);
      console.log(`\n===== ${name} =====`);
      console.log(JSON.stringify(result, null, 2));
      win.destroy();
    }
  } catch (error) {
    console.error('MEASURE ERROR', error);
  } finally {
    app.quit();
  }
});
