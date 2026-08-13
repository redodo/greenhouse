import type { LanguageFn, Mode } from 'highlight.js';

// highlight.js ships no grammar for Hurl (https://hurl.dev) — the plain-text
// HTTP test format, one `.hurl` file per scenario (e.g. flora-code-review's
// tests/api/*.hurl) — so this is a small hand-written one, in the same spirit as
// hcl-lang.ts, registered under the name 'hurl' in highlight.ts. hljs's bundled
// `http` grammar covers only the request/response head of such a file and knows
// nothing of Hurl's own layers (`[Asserts]`/`[Captures]` sections, queries and
// predicates, `{{template}}` variables), which is most of what a .hurl file is.
const hurl: LanguageFn = (hljs) => {
  // Hurl accepts any uppercase token as a method; these are the ones it
  // documents (RFC methods plus the WebDAV/extension ones it lists).
  const METHODS =
    'GET HEAD POST PUT DELETE CONNECT OPTIONS TRACE PATCH ' + 'LINK UNLINK PURGE LOCK UNLOCK PROPFIND VIEW';
  const METHOD_RE = METHODS.split(' ').join('|');

  // What a `[Captures]`/`[Asserts]` line queries the response for, plus the
  // filters that can be chained onto it — both read as calls, so both get
  // `built_in`.
  const QUERIES =
    'status version url header certificate cookie body bytes xpath jsonpath ' +
    'regex variable duration sha256 md5 ip redirects';
  const FILTERS =
    'base64Decode base64Encode base64UrlSafeDecode base64UrlSafeEncode count ' +
    'daysAfterNow daysBeforeNow decode first format htmlEscape htmlUnescape ' +
    'last location nth replace replaceRegex split toDate toFloat toInt ' +
    'toString urlDecode urlEncode urlQueryParam';
  // The predicate a query is asserted with. `==`/`>=`/... are punctuation Hurl
  // spells the same way every language does, so only the named ones are here.
  const PREDICATES =
    'startsWith endsWith contains includes matches exists isBoolean ' +
    'isCollection isEmpty isFloat isInteger isNumber isString isDate ' +
    'isIsoDate isIpv4 isIpv6 isUuid not';

  const TEMPLATE: Mode = {
    className: 'template-variable',
    begin: /\{\{/,
    end: /\}\}/,
  };

  const STRING: Mode = {
    className: 'string',
    begin: '"',
    end: '"',
    contains: [hljs.BACKSLASH_ESCAPE, TEMPLATE],
  };

  return {
    name: 'Hurl',
    aliases: ['hurl'],
    case_insensitive: false,
    keywords: { built_in: `${QUERIES} ${FILTERS}`, keyword: PREDICATES, literal: 'true false null' },
    contains: [
      hljs.HASH_COMMENT_MODE,
      {
        // Request line: `GET {{receiver_url}}/health`. The method is the keyword
        // and the rest of the line is the URL — its own scope so it doesn't fall
        // back to plain text, and no keywords of its own so a path segment
        // spelled like a query (`/test/status`) stays part of the URL.
        begin: new RegExp(`^(?=(?:${METHOD_RE}) )`),
        end: /$/,
        contains: [
          { className: 'keyword', begin: new RegExp(`^(?:${METHOD_RE})\\b`) },
          { className: 'link', begin: /(?=\S)/, end: /$/, contains: [TEMPLATE] },
        ],
      },
      {
        // Expected response line: `HTTP 200`, `HTTP/1.1 200`, `HTTP *`. The
        // status number itself is picked up by the number mode below.
        className: 'keyword',
        begin: /^HTTP(?:\/(?:[\d.]+|\*))?\b/,
      },
      {
        // A section header — `[Asserts]`, `[Options]`, `[QueryStringParams]`, …
        className: 'section',
        begin: /^\[[A-Za-z]+\]/,
      },
      {
        // Multiline body, ``` fenced and optionally typed (```json, ```graphql).
        // Kept as one string run rather than delegating to the body's own
        // grammar — the fence's language is per-entry, and a body is usually
        // full of {{templates}} that aren't valid in it anyway.
        className: 'string',
        begin: /```/,
        end: /```/,
        contains: [TEMPLATE],
      },
      {
        // Oneline body: `file,fixtures/seed_pr.json;`, `base64,SGVsbG8=;`,
        // `hex,decafbad;`.
        className: 'meta',
        begin: /^(?:file|base64|hex),/,
        end: /;/,
        contains: [TEMPLATE],
      },
      STRING,
      {
        // A header line: `Content-Type: application/json`. Its value is literal
        // text, so it is consumed here — as a string, the way a quoted value
        // elsewhere reads — instead of being left to the keyword/number matching
        // that a `[Captures]`/`[Options]` entry (`token: jsonpath "$.id"`,
        // `retry: 40`) does want, which would otherwise colour fragments of e.g.
        // an `X-Hub-Signature-256: sha256=6e36c45…` value. Recognised by the
        // conventional capitalised header name; an all-lowercase one is legal
        // HTTP and simply falls through to the generic `key:` rule below.
        begin: /^(?=[A-Z][\w-]*:)/,
        end: /$/,
        contains: [
          { className: 'attr', begin: /^[A-Z][\w-]*/ },
          // `(?!:)` so the separating colon stays plain, as it is for the
          // generic `key:` rule — the value starts at the first char after it.
          { className: 'string', begin: /(?!:)(?=\S)/, end: /$/, contains: [TEMPLATE] },
        ],
      },
      {
        // `key: value` — an `[Options]` entry, a `[Captures]` name, a form/query
        // param, a lowercase header. Same idea as hcl-lang.ts's attr mode: the
        // key gets its own scope so it doesn't read as plain text.
        className: 'attr',
        begin: /^[ \t]*[A-Za-z_][\w-]*(?=:)/,
      },
      TEMPLATE,
      {
        // Numbers, including a duration like `250ms`. Unlike hljs's own
        // C_NUMBER_MODE this refuses to match *inside* a longer bareword, so a
        // hex digest or an id doesn't come out with a stray coloured run.
        className: 'number',
        begin: /\b\d+(?:\.\d+)?(?:ms|s|m)?\b(?![\w.-])/,
      },
    ],
  };
};

export default hurl;
