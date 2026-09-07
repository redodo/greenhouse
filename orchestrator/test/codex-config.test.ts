// The Codex per-task config.toml and the model catalogue the request form
// offers. What's worth pinning: the config declares the sandbox off, empties
// the commit attribution (the hook credits the exact model), and lists the
// greenhouse-agent MCP server with the env Codex hands it (it forwards no other
// environment); and the catalogue reader keeps only the fields the form needs
// and drops hidden models.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderCodexConfig,
  modelsFromCatalogue,
  defaultCodexModel,
  codexModelName,
  FALLBACK_CODEX_MODELS,
} from '../src/codex-config.ts';

test('the generated config.toml turns off the sandbox and wires the MCP server', () => {
  const toml = renderCodexConfig({ taskId: 'abc123' });
  assert.match(toml, /sandbox_mode = "danger-full-access"/);
  assert.match(toml, /approval_policy = "never"/);
  assert.match(toml, /commit_attribution = ""/);
  // The project is trusted so its config.toml (this one) is honoured.
  assert.match(toml, /\[projects\."\/workspace\/repo"\]\ntrust_level = "trusted"/);
  // The MCP server, and the env it needs (Codex forwards nothing else).
  assert.match(toml, /\[mcp_servers\.greenhouse-agent\]/);
  assert.match(toml, /command = "node"/);
  assert.match(toml, /args = \["\/opt\/greenhouse-agent\/server\.js"\]/);
  assert.match(toml, /SIGNAL_FILE = "\/workspace\/repo\/\.agent\/signals\.jsonl"/);
  assert.match(toml, /TASK_ID = "abc123"/);
  assert.match(toml, /GREENHOUSE_SESSION_ID = "abc123"/);
});

test('the catalogue reader keeps the form fields and drops hidden models', () => {
  const models = modelsFromCatalogue([
    {
      id: 'gpt-x',
      model: 'gpt-x',
      displayName: 'GPT-X',
      isDefault: true,
      defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
    },
    { id: 'secret', model: 'secret', displayName: 'Secret', hidden: true, supportedReasoningEfforts: [] },
  ]);
  assert.deepEqual(models, [
    { id: 'gpt-x', displayName: 'GPT-X', efforts: ['low', 'high'], defaultEffort: 'medium', isDefault: true },
  ]);
});

test('an unparseable catalogue leaves the fallback list in charge', () => {
  assert.deepEqual(modelsFromCatalogue(null), []);
  assert.equal(defaultCodexModel(null), FALLBACK_CODEX_MODELS.find((m) => m.isDefault)!.id);
  assert.equal(defaultCodexModel([]), FALLBACK_CODEX_MODELS.find((m) => m.isDefault)!.id);
});

test('a model id is credited by its catalogue name, or by the id when unknown', () => {
  assert.equal(codexModelName(FALLBACK_CODEX_MODELS, 'gpt-6-astra'), 'GPT-6-Astra');
  assert.equal(codexModelName(FALLBACK_CODEX_MODELS, 'gpt-9-nova'), 'gpt-9-nova');
});
