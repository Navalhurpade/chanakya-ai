import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const content = `Here are the emails regarding job opportunities and applications received in the last 4 days:

1. **Neo Early Alert: Dataflow is Hiring for Senior Software Development Engineer**
   - **Sender:** Naukri (\`donotreply@naukri.com\`)
   - **Date:** Dec 12, 2026
   - **Snippet:** Neo found an early applicant opportunity for you as a Senior Software Development Engineer at Dataflow.

2. **Software Engineer II at Indeed**
   - **Sender:** Jushey via Instahyre (\`jushey@tryinstahyre.com\`)
   - **Date:** Dec 12, 2026
   - **Snippet:** Opportunity for a Software Engineer II role at Indeed (Work From Home).

3. **Update on the status of your Mastercard application**
   - **Sender:** Mastercard Talent (\`talent@careers.mastercard.com\`)
   - **Date:** Dec 11, 2026
   - **Snippet:** Status update regarding your application/hiring needs at Mastercard.`;

const normalized = content.replace(/(\n{3,}|\n{2})/g, (m) => (m.length >= 3 ? '\n\n' : '\n'));

for (const [label, value] of [
  ['RAW', content],
  ['NORMALIZED', normalized],
]) {
  const html = renderToStaticMarkup(
    React.createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, value),
  );
  fs.writeFileSync(`.tmp-${label}.html.fragment`, html, 'utf8');
  console.log(`\n===== ${label} HTML =====`);
  console.log(html);
}
