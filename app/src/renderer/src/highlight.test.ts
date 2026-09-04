import { describe, expect, it } from 'vitest';
import { wrapRanges, highlightFencedCode, parseMarkdownSegments, langFor } from './highlight';

describe('wrapRanges', () => {
  it('wraps a plaintext char range across hljs token spans', () => {
    const out = wrapRanges('<span class="hljs-keyword">const</span> x', [[0, 5]]);
    expect(out).toContain('<mark>');
    expect(out).toContain('</mark>');
  });

  it('counts an HTML entity as a single plaintext char', () => {
    // 'a<b' rendered is 'a&lt;b'; range [1,2] must wrap just the '<'
    expect(wrapRanges('a&lt;b', [[1, 2]])).toBe('a<mark>&lt;</mark>b');
  });

  it('stays well-nested when a range ends outside the token it starts in', () => {
    // 'You must run once' with only 'You' tokenised: the wrap must not be left
    // open across the hljs </span> (the browser would close it there, cutting
    // the emphasis short at 'You').
    const out = wrapRanges('<span class="hljs-type-ref">You</span> must run once', [[0, 14]], {
      tag: 'span',
      className: 'diff-word-add',
    });
    expect(out).toBe(
      '<span class="hljs-type-ref"><span class="diff-word-add wrap-join-next">You</span></span>' +
        '<span class="diff-word-add wrap-join-prev"> must run o</span>nce',
    );
  });

  it('supports a classed element tag (word-diff)', () => {
    expect(wrapRanges('abc', [[0, 1]], { tag: 'span', className: 'diff-word-add' })).toBe(
      '<span class="diff-word-add">a</span>bc',
    );
  });
});

describe('highlightFencedCode', () => {
  it('emits hljs token spans for a known language', () => {
    expect(highlightFencedCode('const x = 1;', 'typescript')).toContain('hljs-keyword');
  });

  it('escapes and stays safe when the language is unknown', () => {
    const out = highlightFencedCode('<script>alert(1)</script>', 'not-a-lang');
    expect(out).toContain('&lt;script&gt;');
    expect(out).not.toContain('<script>');
  });
});

describe('langFor', () => {
  it('maps Terraform/HCL extensions to the hcl grammar', () => {
    expect(langFor('infra/database.tf')).toBe('hcl');
    expect(langFor('prod.tfvars')).toBe('hcl');
    expect(langFor('.terraform.lock.hcl')).toBe('hcl');
  });
  it('maps .hurl files to the hurl grammar', () => {
    expect(langFor('tests/api/happy_path.hurl')).toBe('hurl');
  });
  it('maps svg to the xml grammar, like html', () => {
    expect(langFor('design/flow.svg')).toBe('xml');
  });
  it('leaves prose in a Jinja template alone (no type refs between the tags)', () => {
    const njk = highlightFencedCode('{% if tip %}\nFeature request: {{ title }}\n{% endif %}', 'django');
    expect(njk).toContain('hljs-template-tag');
    expect(njk).toContain('hljs-template-variable');
    expect(njk).not.toContain('hljs-type-ref');
    // ...while a real code grammar still gets them.
    expect(highlightFencedCode('def f(m: Market): pass', 'python')).toContain('hljs-type-ref');
  });
  it('leaves prose in a Markdown file alone (sentence capitals are not type refs)', () => {
    const md = highlightFencedCode('## 5. Line migration\n\nThe anchor is immutable. Otherwise it drifts.', 'markdown');
    expect(md).toContain('hljs-section');
    expect(md).not.toContain('hljs-type-ref');
  });
  it('maps LaTeX documents, and the packages/classes they load, to the latex grammar', () => {
    expect(langFor('paper/main.tex')).toBe('latex');
    expect(langFor('paper/greenhouse.sty')).toBe('latex');
    expect(langFor('paper/thesis.cls')).toBe('latex');
  });
  it('leaves prose in a LaTeX document alone (braced arguments are not type refs)', () => {
    const tex = highlightFencedCode('\\title{The Migration Algorithm}\nSee Section~\\ref{sec:one}.', 'latex');
    expect(tex).toContain('hljs-keyword');
    expect(tex).not.toContain('hljs-type-ref');
  });
  it('maps Jinja-family templates, nunjucks included, to the django grammar', () => {
    expect(langFor('orchestrator/prompts/reasons/initial.njk')).toBe('django');
    expect(langFor('roles/web/templates/nginx.conf.j2')).toBe('django');
  });
});

describe('highlightFencedCode (hcl)', () => {
  it('highlights resource blocks, interpolation and heredocs', () => {
    const out = highlightFencedCode(
      [
        'resource "google_sql_database" "default" {',
        '  name  = "${local.service_name}"',
        '  count = 1',
        '  filter = chomp(<<-EOT',
        '    a query',
        '  EOT',
        '  )',
        '}',
      ].join('\n'),
      'hcl',
    );
    expect(out).toContain('hljs-keyword'); // resource
    expect(out).toContain('hljs-attr'); // name / count / filter
    expect(out).toContain('hljs-subst'); // ${local.service_name}
    expect(out).toContain('hljs-number'); // 1
    expect(out).toContain('EOT'); // heredoc body survives
  });
});

describe('highlightFencedCode (hurl)', () => {
  const sample = [
    '# a scenario',
    'POST {{harness_url}}/test/status',
    'Content-Type: application/json',
    'X-Hub-Signature-256: sha256=6e36c45cbff7',
    'file,fixtures/seed.json;',
    'HTTP 202',
    '[Captures]',
    'id: jsonpath "$.id" toInt',
    '[Asserts]',
    'jsonpath "$[0].event" == "COMMENT"',
    'header "Location" not exists',
  ].join('\n');

  it('highlights the request line, sections, captures and asserts', () => {
    const out = highlightFencedCode(sample, 'hurl');
    expect(out).toContain('hljs-comment');
    expect(out).toContain('>POST<'); // method, its own keyword token
    expect(out).toContain('hljs-link'); // the URL after it
    expect(out).toContain('hljs-template-variable'); // {{harness_url}}
    expect(out).toContain('hljs-section'); // [Captures] / [Asserts]
    expect(out).toContain('hljs-attr'); // Content-Type: / id:
    expect(out).toContain('hljs-built_in'); // jsonpath / header / toInt
    expect(out).toContain('hljs-keyword'); // HTTP, not, exists
    expect(out).toContain('hljs-meta'); // file,…; oneline body
    expect(out).toContain('>202<'); // status number
  });

  it('leaves a header value alone rather than tokenising fragments of it', () => {
    // `sha256` is a real Hurl query and `6e36` parses as a number, but inside a
    // header value both are just literal text — the whole value is one string.
    const out = highlightFencedCode(sample, 'hurl');
    expect(out).toContain('<span class="hljs-string">sha256=6e36c45cbff7</span>');
  });
});

describe('highlightFencedCode (markdown)', () => {
  it('keeps an inline code span out of emphasis, in a heading and in prose', () => {
    // An `_` between backticks used to open an italic run that swallowed
    // everything up to the next `_`, three lines down and inside another code
    // span (markdown-lang.ts).
    const out = highlightFencedCode(
      [
        '### `read_df(uris)`',
        '',
        'Reads JSON Lines from one or more URIs into a single `DataFrame`. This is',
        'what an exporter calls on the `gs_files` it is handed:',
      ].join('\n'),
      'markdown',
    );
    expect(out).toContain('<span class="hljs-code">`read_df(uris)`</span>');
    expect(out).toContain('<span class="hljs-code">`gs_files`</span>');
    expect(out).not.toContain('hljs-emphasis');
  });

  it('still reads emphasis, bold and a fence outside a code span', () => {
    const out = highlightFencedCode('a *star* and _under_ and **bold** run', 'markdown');
    expect(out).toContain('<span class="hljs-emphasis">*star*</span>');
    expect(out).toContain('<span class="hljs-emphasis">_under_</span>');
    expect(out).toContain('<span class="hljs-strong">**bold**</span>');
    // A ``` fence stays one code block (reopened per line, as every multi-line
    // token is) rather than being cut short by the inline span.
    expect(highlightFencedCode('```js\nconst a_b = 1;\n```', 'markdown')).toBe(
      ['```js', 'const a_b = 1;', '```'].map((l) => `<span class="hljs-code">${l}</span>`).join('\n'),
    );
  });

  it('reads a code span whose closing backtick is a line down', () => {
    // A span that wraps used to end at the line break, which left the `_` of
    // `node_modules` to open an italic run over everything after it
    // (markdown-lang.ts). app/README.md's own wording.
    const out = highlightFencedCode(
      [
        '`package.json` has its own `"postinstall": "node',
        'node_modules/electron/install.js"`. Bun runs a *root* lifecycle script.',
      ].join('\n'),
      'markdown',
    ).split('\n');
    expect(out[0]).toContain('<span class="hljs-code">`&quot;postinstall&quot;: &quot;node</span>');
    expect(out[1]).toContain('<span class="hljs-code">node_modules/electron/install.js&quot;`</span>');
    expect(out[1]).toContain('<span class="hljs-emphasis">*root*</span>');
  });

  it('bounds an unpaired backtick at the blank line and at a fence', () => {
    // How far a wrapping span may reach: to the end of its paragraph, and up to
    // the ``` that opens a code block of its own.
    expect(highlightFencedCode('a ` stray backtick\n\nand `code` here', 'markdown').split('\n')).toEqual([
      'a ` stray backtick',
      '',
      'and <span class="hljs-code">`code`</span> here',
    ]);
    expect(highlightFencedCode('a ` stray backtick\n```js\nconst a_b = 1;\n```', 'markdown').split('\n')).toEqual([
      'a ` stray backtick',
      ...['```js', 'const a_b = 1;', '```'].map((l) => `<span class="hljs-code">${l}</span>`),
    ]);
  });

  it('leaves a setext heading its underline', () => {
    // The code span starts on the same character the heading's own lookahead
    // does, so it goes in behind that one.
    const out = highlightFencedCode('`a_b` title\n===========\n\nbody', 'markdown');
    expect(out.split('\n')).toEqual([
      '<span class="hljs-section"><span class="hljs-code">`a_b`</span> title</span>',
      '<span class="hljs-section">===========</span>',
      '',
      'body',
    ]);
  });
});

describe('parseMarkdownSegments', () => {
  it('splits fenced code from surrounding prose in order', () => {
    const segs = parseMarkdownSegments('doc\n```ts\nconst x = 1\n```\nmore');
    expect(segs.map((s) => s.kind)).toEqual(['text', 'code', 'text']);
    expect(segs[1]).toMatchObject({ kind: 'code', text: 'const x = 1' });
  });

  it('returns a single text segment when there is no fence', () => {
    const segs = parseMarkdownSegments('just prose');
    expect(segs).toEqual([{ kind: 'text', text: 'just prose' }]);
  });
});
