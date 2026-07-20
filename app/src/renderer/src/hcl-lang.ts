import type { LanguageFn, Mode } from 'highlight.js';

// highlight.js ships no grammar for HCL/Terraform (used by infra/*.tf, *.tfvars
// and .terraform.lock.hcl), so this is a small hand-written one, modeled on
// hljs's own bundled bash.js (comments, "..." strings with ${...}
// interpolation via a recursive `subst` mode, and <<EOF/<<-EOF heredocs via
// `END_SAME_AS_BEGIN`) — registered under the name 'hcl' in highlight.ts.
const hcl: LanguageFn = (hljs) => {
  // Block-type and expression keywords. HCL has no fixed keyword list (block
  // types like `resource`/`variable` are really just conventional labels), so
  // this covers Terraform's own reserved words plus the block types every
  // provider config uses.
  const KEYWORD_LIST =
    'resource data variable output module provider locals terraform ' +
    'for_each for in if else endif dynamic depends_on lifecycle provisioner ' +
    'connection backend required_providers required_version moved import check';
  const KEYWORDS = { keyword: KEYWORD_LIST, literal: 'true false null' };

  const SUBST: Mode = {
    className: 'subst',
    begin: /\$\{/,
    end: /\}/,
    keywords: KEYWORDS,
    contains: [], // filled in below once STRING exists (mutual recursion)
  };

  const STRING: Mode = {
    className: 'string',
    begin: '"',
    end: '"',
    contains: [hljs.BACKSLASH_ESCAPE, SUBST],
  };

  SUBST.contains = [STRING, hljs.C_NUMBER_MODE, 'self'];

  const HEREDOC: Mode = {
    begin: /<<-?\s*(?=\w+)/,
    starts: {
      contains: [hljs.END_SAME_AS_BEGIN({ begin: /(\w+)/, end: /(\w+)/, className: 'string' })],
    },
  };

  return {
    name: 'HCL',
    aliases: ['terraform', 'tf', 'tfvars'],
    case_insensitive: false,
    keywords: KEYWORDS,
    contains: [
      hljs.HASH_COMMENT_MODE,
      hljs.C_LINE_COMMENT_MODE,
      hljs.C_BLOCK_COMMENT_MODE,
      STRING,
      HEREDOC,
      hljs.C_NUMBER_MODE,
      {
        // `key = value` attribute assignment — the key gets its own scope,
        // same idea as yaml.js's KEY mode, so it doesn't fall back to plain text.
        className: 'attr',
        begin: /[A-Za-z_][\w-]*(?=\s*=(?!=))/,
      },
      {
        // nested block labels with no quoted name of their own, e.g.
        // `settings {`/`backup_configuration {` — excludes KEYWORD_LIST so a
        // block-opener keyword directly followed by `{` (`locals {`,
        // `terraform {`) still colors as a keyword instead of a title.
        className: 'title',
        begin: new RegExp(`(?!(?:${KEYWORD_LIST.split(' ').join('|')})\\b)[A-Za-z_][\\w-]*(?=\\s*\\{)`),
      },
    ],
  };
};

export default hcl;
