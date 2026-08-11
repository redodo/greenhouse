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
