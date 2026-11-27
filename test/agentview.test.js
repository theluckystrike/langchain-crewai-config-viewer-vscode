'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  detectFormat,
  inferProvider,
  findSecretHit,
  parseAgentConfig,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryCsv,
  buildInventoryMarkdown,
} = require('../src/agentview');
const { AgentViewModel } = require('../src/view');
const { editorHtml, csp } = require('../src/html');

const SAMPLES = path.join(__dirname, '..', 'samples');

describe('AI Agent & LangGraph config parser', () => {
  it('detects langgraph.json, agents.yaml, tasks.yaml and crew.yaml formats accurately', () => {
    assert.equal(detectFormat('{"graphs":{"a":"./a.py:g"}}', 'langgraph.json'), 'LangGraph Config');
    assert.equal(detectFormat('researcher:\n  role: Analyst', 'agents.yaml'), 'CrewAI Agents');
    assert.equal(detectFormat('t1:\n  expected_output: report', 'tasks.yaml'), 'CrewAI Tasks');
    assert.equal(detectFormat('process: sequential\nagents:\n  - a\ntasks:\n  - t', 'crew.yaml'), 'CrewAI Crew');
  });

  it('infers LLM providers and detects hardcoded API keys', () => {
    assert.equal(inferProvider('anthropic/claude-3-7-sonnet'), 'anthropic');
    assert.equal(inferProvider('gpt-4o'), 'openai');
    assert.equal(inferProvider('gemini-2.5-pro'), 'google');
    assert.equal(findSecretHit('api_key: sk-proj-1234567890abcdefghijklmno'), 'OpenAI API key');
    assert.equal(findSecretHit('api_key: ${OPENAI_API_KEY}'), null);
  });

  it('parses sample agents.yaml and flags high temp, unbounded loop, delegation+exec and short backstory', () => {
    const buf = fs.readFileSync(path.join(SAMPLES, 'agents.yaml'));
    const parsed = parseAgentConfig(buf, 'agents.yaml');
    assert.equal(parsed.meta.format, 'CrewAI Agents');
    assert.equal(parsed.rows.length, 3);
    assert.ok(parsed.graphItems.length >= 5);
    assert.equal(parsed.modelItems.length, 3);
    const rules = new Set(parsed.findings.map((f) => f.rule));
    assert.ok(rules.has('AGENT-HIGH-TEMP'));
    assert.ok(rules.has('AGENT-UNBOUNDED-LOOP'));
    assert.ok(rules.has('AGENT-DELEGATION-EXEC'));
    assert.ok(rules.has('AGENT-EMPTY-BACKSTORY'));
  });

  it('parses sample langgraph.json and flags missing auth and wildcard CORS', () => {
    const buf = fs.readFileSync(path.join(SAMPLES, 'langgraph.json'));
    const parsed = parseAgentConfig(buf, 'langgraph.json');
    assert.equal(parsed.meta.format, 'LangGraph Config');
    assert.ok(parsed.graphItems.length >= 2);
    const rules = new Set(parsed.findings.map((f) => f.rule));
    assert.ok(rules.has('LANGGRAPH-NO-AUTH'));
    assert.ok(rules.has('LANGGRAPH-WILDCARD-CORS'));
  });

  it('flags hardcoded API keys in langgraph.json env and agents.yaml', () => {
    const badJson = JSON.stringify({
      graphs: { bot: './bot.py:graph' },
      env: { OPENAI_API_KEY: 'sk-proj-abcdefghijklmnopqrstuvwxyz12345' },
    });
    const p1 = parseAgentConfig(badJson, 'langgraph.json');
    assert.ok(p1.findings.some((f) => f.rule === 'AGENT-HARDCODED-KEY'));

    const badYaml = 'bot:\n  role: Helper\n  backstory: Detailed prompt context here.\n  api_key: sk-ant-abcdefghijklmnopqrstuvwxyz12345\n  max_iter: 5\n';
    const p2 = parseAgentConfig(badYaml, 'agents.yaml');
    assert.ok(p2.findings.some((f) => f.rule === 'AGENT-HARDCODED-KEY'));
  });

  it('parses sample tasks.yaml and builds task-to-agent and task-to-tool graph edges', () => {
    const buf = fs.readFileSync(path.join(SAMPLES, 'tasks.yaml'));
    const parsed = parseAgentConfig(buf, 'tasks.yaml');
    assert.equal(parsed.meta.format, 'CrewAI Tasks');
    assert.equal(parsed.rows.length, 2);
    assert.ok(parsed.graphItems.some((g) => g.relation === 'task -> agent' && g.target === 'research_analyst'));
    assert.ok(parsed.graphItems.some((g) => g.relation === 'task -> tool' && g.target === 'code_interpreter'));
  });

  it('filters and paginates via AgentViewModel and generates audit/diff/inventory exports', () => {
    const p1 = parseAgentConfig(fs.readFileSync(path.join(SAMPLES, 'agents.yaml')), 'agents.yaml');
    const p2 = parseAgentConfig('research_analyst:\n  role: Lead\n  backstory: Detailed prompt context here.\n  llm: gpt-4.1\n  max_iter: 10\n', 'agents.prod.yaml');
    const vm = new AgentViewModel(p1, 'agents.yaml', 800);
    assert.equal(vm.totalCount(), p1.rows.length);
    assert.ok(vm.setFilter({ kind: 'findings', text: 'code_executor' }) >= 1);
    assert.ok(vm.detail(1).name);

    const audit = buildAuditMarkdown([{ fileName: 'agents.yaml', parsed: p1 }]);
    assert.ok(audit.includes('# AI Agent & LangGraph Security & Prompt Hygiene Audit'));

    const diff = buildDiffMarkdown('agents.yaml', p1, 'agents.prod.yaml', p2);
    assert.ok(diff.includes('Changed Entries'));
    assert.ok(diff.includes('research_analyst'));

    const csv = buildInventoryCsv(p1);
    assert.ok(csv.startsWith('line,format,category,scope,name,value,security,risk,errors,warnings'));
    const md = buildInventoryMarkdown(p1, 'agents.yaml');
    assert.ok(md.includes('# AI Agent & LangGraph Inventory: agents.yaml'));
  });

  it('builds strict CSP HTML without unsafe-inline', () => {
    const header = csp('vscode-resource:', 'abc123');
    assert.ok(header.includes("default-src 'none'"));
    assert.ok(!header.includes('unsafe-inline'));
    const html = editorHtml({ cspSource: 'vscode-resource:', script: 'v.js', styleUri: 'v.css', title: 'agents.yaml', nonce: 'abc123' });
    assert.ok(html.includes('nonce="abc123"'));
  });
});
