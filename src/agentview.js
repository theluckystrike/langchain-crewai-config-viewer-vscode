'use strict';
// Offline parser and static auditor for langgraph.json, agents.yaml, tasks.yaml and crew.yaml.
// Pure JavaScript, zero network or child_process calls.

const SECRET_PATTERNS = [
  { name: 'OpenAI API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Groq API key', re: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { name: 'Hugging Face token', re: /\bhf_[A-Za-z0-9]{20,}\b/ },
  { name: 'Google AI API key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: 'xAI API key', re: /\bxai-[A-Za-z0-9]{20,}\b/ },
];

const EXEC_TOOL_RE = /(code_interpreter|shell|bash|terminal|python_repl|exec|run_command|system_cmd)/i;

function detectFormat(text, fileName) {
  const lower = String(fileName || '').toLowerCase();
  const trimmed = String(text || '').trim();
  if (lower.includes('langgraph') || (trimmed.startsWith('{') && /"graphs"\s*:/.test(trimmed))) {
    return 'LangGraph Config';
  }
  if (lower.includes('tasks')) return 'CrewAI Tasks';
  if (lower.includes('crew')) return 'CrewAI Crew';
  if (lower.includes('agents')) return 'CrewAI Agents';
  if (/^\s*(process|manager_llm|agents)\s*:/m.test(text) && /^\s*tasks\s*:/m.test(text)) {
    return 'CrewAI Crew';
  }
  if (/^\s*expected_output\s*:/m.test(text)) return 'CrewAI Tasks';
  return 'CrewAI Agents';
}

function inferProvider(modelStr) {
  const s = String(modelStr || '').toLowerCase();
  if (!s) return 'unspecified';
  if (s.includes('/')) return s.split('/')[0];
  if (s.startsWith('gpt-') || s.startsWith('o1') || s.startsWith('o3') || s.startsWith('o4')) return 'openai';
  if (s.startsWith('claude')) return 'anthropic';
  if (s.startsWith('gemini')) return 'google';
  if (s.startsWith('llama') || s.startsWith('mixtral') || s.startsWith('qwen') || s.startsWith('deepseek')) return 'open-weights';
  if (s.startsWith('mistral')) return 'mistral';
  return 'custom';
}

function stripYamlScalar(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  const hashIdx = s.indexOf(' #');
  if (hashIdx >= 0) s = s.slice(0, hashIdx).trim();
  return s;
}

function parseSimpleYamlTopBlocks(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  let cur = null;
  let curProp = null;
  let blockScalarIndent = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNum = i + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = raw.match(/^(\s*)/)[1].length;

    if (blockScalarIndent >= 0) {
      if (indent > blockScalarIndent) {
        if (cur && curProp) {
          cur.props[curProp] = cur.props[curProp] ? `${cur.props[curProp]}\n${trimmed}` : trimmed;
        }
        continue;
      }
      blockScalarIndent = -1;
    }

    if (indent === 0) {
      const m = raw.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1];
      const val = stripYamlScalar(m[2]);
      cur = { name: key, line: lineNum, scalar: val, props: {}, lists: {}, rawLines: [raw] };
      blocks.push(cur);
      curProp = null;
      continue;
    }

    if (!cur) continue;
    cur.rawLines.push(raw);

    if (trimmed.startsWith('- ')) {
      const item = stripYamlScalar(trimmed.slice(2));
      const listKey = curProp || '_items';
      if (!cur.lists[listKey]) cur.lists[listKey] = [];
      cur.lists[listKey].push(item);
      continue;
    }

    const kv = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (kv) {
      const k = kv[1];
      const vRaw = kv[2].trim();
      curProp = k;
      if (vRaw === '|' || vRaw === '>' || vRaw === '|-' || vRaw === '>-') {
        cur.props[k] = '';
        blockScalarIndent = indent;
      } else if (vRaw.startsWith('[') && vRaw.endsWith(']')) {
        const inner = vRaw.slice(1, -1).trim();
        cur.lists[k] = inner ? inner.split(',').map((x) => stripYamlScalar(x)).filter(Boolean) : [];
        cur.props[k] = cur.lists[k].join(', ');
      } else {
        cur.props[k] = stripYamlScalar(vRaw);
      }
    }
  }
  return blocks;
}

function findSecretHit(str) {
  const s = String(str || '');
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(s)) return pat.name;
  }
  return null;
}

function parseAgentConfig(bufOrStr, fileName = 'agents.yaml') {
  const text = Buffer.isBuffer(bufOrStr) ? bufOrStr.toString('utf8') : String(bufOrStr || '');
  const lines = text.split(/\r?\n/);
  const format = detectFormat(text, fileName);

  const rows = [];
  const graphItems = [];
  const modelItems = [];
  const hygieneItems = [];
  const findings = [];

  function addFinding(severity, category, rule, line, target, message, rowRef) {
    const f = { severity, category, rule, line, target, message };
    findings.push(f);
    if (rowRef) {
      rowRef.findings.push(f);
      if (severity === 'error') rowRef.errorCount += 1;
      else rowRef.warningCount += 1;
      rowRef.risk = rowRef.errorCount > 0 ? 'error' : (rowRef.warningCount > 0 ? 'warning' : 'ok');
    }
  }

  function lineOfKey(needle) {
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].includes(needle)) return i + 1;
    }
    return 1;
  }

  if (format === 'LangGraph Config') {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error(`Invalid JSON in ${fileName}: ${e.message}`);
    }
    const graphs = data.graphs && typeof data.graphs === 'object' ? data.graphs : {};
    const deps = Array.isArray(data.dependencies) ? data.dependencies : [];

    for (const [graphId, entry] of Object.entries(graphs)) {
      const lineNum = lineOfKey(`"${graphId}"`);
      const targetStr = typeof entry === 'string' ? entry : JSON.stringify(entry);
      const row = {
        index: rows.length + 1,
        line: lineNum,
        name: graphId,
        scope: 'graphs',
        kind: 'graph',
        value: targetStr,
        security: data.auth ? 'auth-configured' : 'no-auth',
        badge: 'langgraph',
        risk: 'ok',
        errorCount: 0,
        warningCount: 0,
        raw: `"${graphId}": ${JSON.stringify(entry)}`,
        findings: [],
        attrs: [
          { key: 'Format', value: format },
          { key: 'Graph ID', value: graphId },
          { key: 'Entrypoint', value: targetStr },
          { key: 'Python Version', value: String(data.python_version || 'default') },
          { key: 'Line', value: String(lineNum) },
        ],
      };
      rows.push(row);
      graphItems.push({
        line: lineNum,
        source: graphId,
        relation: 'entrypoint',
        target: targetStr,
        detail: `Python ${data.python_version || 'default'}`,
      });
    }

    for (const dep of deps) {
      const lineNum = lineOfKey(String(dep));
      const isLocal = String(dep).startsWith('.') || String(dep).startsWith('/');
      rows.push({
        index: rows.length + 1,
        line: lineNum,
        name: String(dep),
        scope: 'dependencies',
        kind: 'general',
        value: isLocal ? 'local package' : 'registry package',
        security: 'standard',
        badge: 'dep',
        risk: 'ok',
        errorCount: 0,
        warningCount: 0,
        raw: JSON.stringify(dep),
        findings: [],
        attrs: [
          { key: 'Dependency', value: String(dep) },
          { key: 'Kind', value: isLocal ? 'Local Path' : 'Package' },
          { key: 'Line', value: String(lineNum) },
        ],
      });
    }

    if (data.env && typeof data.env === 'object' && !Array.isArray(data.env)) {
      for (const [k, v] of Object.entries(data.env)) {
        const lineNum = lineOfKey(`"${k}"`);
        const valStr = String(v);
        const secretHit = findSecretHit(valStr);
        const looksSecretKey = /(api_key|secret|token|password)/i.test(k) && !valStr.startsWith('${') && valStr.length > 6;
        const row = {
          index: rows.length + 1,
          line: lineNum,
          name: k,
          scope: 'env',
          kind: 'hygiene',
          value: secretHit || looksSecretKey ? '[redacted inline secret]' : valStr,
          security: secretHit || looksSecretKey ? 'hardcoded-secret' : 'env-var',
          badge: 'env',
          risk: 'ok',
          errorCount: 0,
          warningCount: 0,
          raw: `"${k}": "${secretHit || looksSecretKey ? '***' : valStr}"`,
          findings: [],
          attrs: [
            { key: 'Env Key', value: k },
            { key: 'Status', value: secretHit || looksSecretKey ? 'Hardcoded secret' : 'Safe' },
            { key: 'Line', value: String(lineNum) },
          ],
        };
        rows.push(row);
        if (secretHit || looksSecretKey) {
          const msg = secretHit
            ? `Hardcoded ${secretHit} in langgraph.json env.${k}. Move to .env file reference.`
            : `Plaintext credential in env.${k}. Reference a .env file instead of committing secrets.`;
          hygieneItems.push({ line: lineNum, target: k, check: 'Secret Hygiene', status: 'error', detail: msg });
          addFinding('error', 'Secrets', secretHit ? 'AGENT-HARDCODED-KEY' : 'AGENT-ENV-SECRET', lineNum, k, msg, row);
        } else {
          hygieneItems.push({ line: lineNum, target: k, check: 'Env Config', status: 'ok', detail: 'Non-secret environment variable' });
        }
      }
    } else if (typeof data.env === 'string') {
      const lineNum = lineOfKey('"env"');
      hygieneItems.push({ line: lineNum, target: 'env', check: 'Env File', status: 'ok', detail: `Loads secrets from ${data.env}` });
    }

    if (!data.auth) {
      const msg = 'langgraph.json defines no auth handler. Add an auth.path handler before deploying publicly.';
      hygieneItems.push({ line: 1, target: 'auth', check: 'API Auth', status: 'warning', detail: msg });
      addFinding('warning', 'Security', 'LANGGRAPH-NO-AUTH', 1, 'auth', msg, rows[0] || null);
    }

    if (data.http && data.http.cors && Array.isArray(data.http.cors.allow_origins) && data.http.cors.allow_origins.includes('*')) {
      const lineNum = lineOfKey('allow_origins');
      const msg = 'http.cors.allow_origins contains wildcard "*". Restrict to trusted dashboard origins.';
      hygieneItems.push({ line: lineNum, target: 'http.cors', check: 'CORS Policy', status: 'warning', detail: msg });
      addFinding('warning', 'Security', 'LANGGRAPH-WILDCARD-CORS', lineNum, 'http.cors', msg, null);
    }

    if (data.store || data.checkpointer) {
      const lineNum = lineOfKey(data.store ? '"store"' : '"checkpointer"');
      modelItems.push({
        line: lineNum,
        agent: 'langgraph-runtime',
        provider: 'langgraph',
        model: `python ${data.python_version || '3.11'}`,
        temperature: '-',
        limits: `${data.store ? 'store' : ''}${data.store && data.checkpointer ? ' + ' : ''}${data.checkpointer ? 'checkpointer' : ''}`,
      });
    }
  } else {
    // CrewAI YAML (agents.yaml, tasks.yaml, crew.yaml)
    const blocks = parseSimpleYamlTopBlocks(text);
    for (const blk of blocks) {
      const p = blk.props;
      const toolsList = blk.lists.tools || (p.tools ? p.tools.split(',').map((s) => s.trim()).filter(Boolean) : []);
      const contextList = blk.lists.context || [];
      const modelVal = p.llm || p.model || p.manager_llm || p.function_calling_llm || '';
      const provider = inferProvider(modelVal);
      const tempVal = p.temperature !== undefined ? Number(p.temperature) : null;
      const maxIter = p.max_iter !== undefined ? Number(p.max_iter) : null;
      const maxRpm = p.max_rpm !== undefined ? Number(p.max_rpm) : null;
      const allowDelegation = /^(true|yes|1)$/i.test(String(p.allow_delegation || ''));
      const verbose = /^(true|yes|1)$/i.test(String(p.verbose || ''));

      const isAgent = format === 'CrewAI Agents' || !!(p.role || p.goal || p.backstory);
      const isTask = format === 'CrewAI Tasks' || !!(p.description || p.expected_output || p.agent);
      const kind = isAgent ? 'model' : (isTask ? 'graph' : 'general');

      const summaryVal = isAgent
        ? `${modelVal || 'default-llm'}${tempVal != null && Number.isFinite(tempVal) ? ` (temp ${tempVal})` : ''}${toolsList.length ? ` · ${toolsList.length} tools` : ''}`
        : (isTask
          ? `agent=${p.agent || 'unassigned'}${toolsList.length ? ` · ${toolsList.length} tools` : ''}`
          : (blk.scalar || Object.entries(p).map(([k, v]) => `${k}=${v}`).slice(0, 3).join(', ') || `${(blk.lists._items || []).length} items`));

      const row = {
        index: rows.length + 1,
        line: blk.line,
        name: blk.name,
        scope: format === 'CrewAI Tasks' ? 'task' : (format === 'CrewAI Crew' ? 'crew' : 'agent'),
        kind,
        value: summaryVal,
        security: allowDelegation ? 'delegation-on' : 'standard',
        badge: isAgent ? 'agent' : (isTask ? 'task' : 'crew'),
        risk: 'ok',
        errorCount: 0,
        warningCount: 0,
        raw: blk.rawLines.join('\n'),
        findings: [],
        attrs: [
          { key: 'Format', value: format },
          { key: 'Name', value: blk.name },
          ...(p.role ? [{ key: 'Role', value: p.role }] : []),
          ...(p.agent ? [{ key: 'Assigned Agent', value: p.agent }] : []),
          ...(modelVal ? [{ key: 'Model / LLM', value: `${modelVal} (${provider})` }] : []),
          ...(tempVal != null && Number.isFinite(tempVal) ? [{ key: 'Temperature', value: String(tempVal) }] : []),
          ...(toolsList.length ? [{ key: 'Tools', value: toolsList.join(', ') }] : []),
          ...(contextList.length ? [{ key: 'Context Tasks', value: contextList.join(', ') }] : []),
          ...(p.max_iter ? [{ key: 'max_iter', value: p.max_iter }] : []),
          { key: 'Line', value: String(blk.line) },
        ],
      };
      rows.push(row);

      if (toolsList.length) {
        for (const t of toolsList) {
          graphItems.push({
            line: blk.line,
            source: blk.name,
            relation: isTask ? 'task -> tool' : 'agent -> tool',
            target: t,
            detail: EXEC_TOOL_RE.test(t) ? 'Privileged execution tool' : 'Standard tool',
          });
        }
      }
      if (isTask && p.agent) {
        graphItems.push({
          line: blk.line,
          source: blk.name,
          relation: 'task -> agent',
          target: p.agent,
          detail: contextList.length ? `depends on ${contextList.join(', ')}` : 'direct execution',
        });
      }
      if (allowDelegation) {
        graphItems.push({
          line: blk.line,
          source: blk.name,
          relation: 'delegates',
          target: 'peer agents',
          detail: 'allow_delegation: true',
        });
      }

      if (modelVal || isAgent) {
        modelItems.push({
          line: blk.line,
          agent: blk.name,
          provider,
          model: modelVal || 'default',
          temperature: tempVal != null && Number.isFinite(tempVal) ? String(tempVal) : 'default',
          limits: [maxIter != null ? `max_iter=${maxIter}` : '', maxRpm != null ? `max_rpm=${maxRpm}` : ''].filter(Boolean).join(', ') || 'unbounded',
        });
      }

      // Secret & prompt hygiene checks
      const combinedText = blk.rawLines.join('\n');
      const secretHit = findSecretHit(combinedText);
      if (secretHit) {
        const msg = `Hardcoded ${secretHit} detected inside ${blk.name}. Move credentials to environment variables.`;
        row.security = 'hardcoded-secret';
        hygieneItems.push({ line: blk.line, target: blk.name, check: 'Secret Hygiene', status: 'error', detail: msg });
        addFinding('error', 'Secrets', 'AGENT-HARDCODED-KEY', blk.line, blk.name, msg, row);
      }

      if (tempVal != null && Number.isFinite(tempVal) && tempVal > 1.0) {
        const msg = `High temperature (${tempVal}) on ${blk.name} increases hallucination and tool-call schema failures.`;
        hygieneItems.push({ line: blk.line, target: blk.name, check: 'Temperature', status: 'warning', detail: msg });
        addFinding('warning', 'Model', 'AGENT-HIGH-TEMP', blk.line, blk.name, msg, row);
      }

      if (isAgent && maxIter === null && !p.max_execution_time) {
        const msg = `Agent ${blk.name} has no max_iter or max_execution_time guardrail; runaway loops can drain token budgets.`;
        hygieneItems.push({ line: blk.line, target: blk.name, check: 'Loop Guardrail', status: 'warning', detail: msg });
        addFinding('warning', 'Reliability', 'AGENT-UNBOUNDED-LOOP', blk.line, blk.name, msg, row);
      }

      const hasExecTool = toolsList.some((t) => EXEC_TOOL_RE.test(t));
      if (allowDelegation && hasExecTool) {
        const msg = `Agent ${blk.name} combines allow_delegation: true with privileged execution tools (${toolsList.filter((t) => EXEC_TOOL_RE.test(t)).join(', ')}).`;
        row.security = 'delegation-exec-risk';
        hygieneItems.push({ line: blk.line, target: blk.name, check: 'Tool Privilege', status: 'error', detail: msg });
        addFinding('error', 'Security', 'AGENT-DELEGATION-EXEC', blk.line, blk.name, msg, row);
      }

      if (isAgent && (!p.backstory || p.backstory.trim().length < 10)) {
        const msg = `Agent ${blk.name} has an empty or very short backstory, reducing prompt specificity.`;
        hygieneItems.push({ line: blk.line, target: blk.name, check: 'Prompt Hygiene', status: 'warning', detail: msg });
        addFinding('warning', 'Prompt', 'AGENT-EMPTY-BACKSTORY', blk.line, blk.name, msg, row);
      }

      if (verbose && !secretHit && !(allowDelegation && hasExecTool)) {
        hygieneItems.push({ line: blk.line, target: blk.name, check: 'Logging', status: 'ok', detail: 'verbose: true enabled (review before prod)' });
      }
    }
  }

  const findingErrors = findings.filter((f) => f.severity === 'error').length;
  const findingWarnings = findings.filter((f) => f.severity === 'warning').length;

  return {
    meta: {
      format,
      fileName,
    },
    totalLines: lines.length,
    rows,
    graphItems,
    modelItems,
    hygieneItems,
    findings,
    stats: {
      rowCount: rows.length,
      graphCount: graphItems.length,
      modelCount: modelItems.length,
      hygieneCount: hygieneItems.length,
      findingErrors,
      findingWarnings,
    },
  };
}

function buildAuditMarkdown(entries) {
  const out = ['# AI Agent & LangGraph Security & Prompt Hygiene Audit', ''];
  let totalErrors = 0;
  let totalWarnings = 0;
  for (const e of entries) {
    totalErrors += e.parsed.stats.findingErrors;
    totalWarnings += e.parsed.stats.findingWarnings;
  }
  out.push(`- **Files audited:** ${entries.length}`);
  out.push(`- **Errors:** ${totalErrors}`);
  out.push(`- **Warnings:** ${totalWarnings}`);
  out.push('');

  for (const e of entries) {
    const p = e.parsed;
    out.push(`## ${e.fileName} (${p.meta.format})`);
    out.push('');
    out.push(`- Parsed entries: ${p.stats.rowCount}`);
    out.push(`- Agent-to-tool graph edges: ${p.stats.graphCount}`);
    out.push(`- Models & parameters: ${p.stats.modelCount}`);
    out.push(`- Hygiene checks: ${p.stats.hygieneCount}`);
    out.push('');
    if (p.findings.length) {
      out.push('| Severity | Rule | Line | Target | Finding |');
      out.push('| :--- | :--- | ---: | :--- | :--- |');
      for (const f of p.findings) {
        out.push(`| ${f.severity.toUpperCase()} | \`${f.rule}\` | ${f.line} | \`${f.target}\` | ${f.message.replace(/\|/g, '\\|')} |`);
      }
      out.push('');
    } else {
      out.push('No static security or prompt hygiene findings detected.');
      out.push('');
    }
  }
  return out.join('\n');
}

function buildDiffMarkdown(leftName, leftParsed, rightName, rightParsed) {
  const lMap = new Map(leftParsed.rows.map((r) => [r.name, r.value]));
  const rMap = new Map(rightParsed.rows.map((r) => [r.name, r.value]));
  const allKeys = Array.from(new Set([...lMap.keys(), ...rMap.keys()])).sort();

  const added = [];
  const removed = [];
  const changed = [];
  for (const k of allKeys) {
    if (!lMap.has(k)) added.push({ key: k, right: rMap.get(k) });
    else if (!rMap.has(k)) removed.push({ key: k, left: lMap.get(k) });
    else if (lMap.get(k) !== rMap.get(k)) changed.push({ key: k, left: lMap.get(k), right: rMap.get(k) });
  }

  const out = [
    `# AI Agent & LangGraph Config Diff: ${leftName} vs ${rightName}`,
    '',
    `- **Added:** ${added.length}`,
    `- **Removed:** ${removed.length}`,
    `- **Changed:** ${changed.length}`,
    `- **Findings:** ${leftParsed.findings.length} (${leftName}) vs ${rightParsed.findings.length} (${rightName})`,
    '',
  ];

  if (changed.length) {
    out.push('## Changed Entries', '', '| Entry | Baseline | Target |', '| :--- | :--- | :--- |');
    for (const c of changed) out.push(`| \`${c.key}\` | \`${c.left}\` | \`${c.right}\` |`);
    out.push('');
  }
  if (added.length) {
    out.push('## Added Entries', '', '| Entry | Value |', '| :--- | :--- |');
    for (const a of added) out.push(`| \`${a.key}\` | \`${a.right}\` |`);
    out.push('');
  }
  if (removed.length) {
    out.push('## Removed Entries', '', '| Entry | Previous Value |', '| :--- | :--- |');
    for (const r of removed) out.push(`| \`${r.key}\` | \`${r.left}\` |`);
    out.push('');
  }
  if (!changed.length && !added.length && !removed.length) {
    out.push('No agent, graph or parameter differences found.');
  }
  return out.join('\n');
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildInventoryCsv(parsed) {
  const lines = ['line,format,category,scope,name,value,security,risk,errors,warnings'];
  for (const r of parsed.rows) {
    lines.push([
      r.line,
      parsed.meta.format,
      r.kind,
      r.scope,
      r.name,
      r.value,
      r.security,
      r.risk,
      r.errorCount,
      r.warningCount,
    ].map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function buildInventoryMarkdown(parsed, fileName) {
  const out = [
    `# AI Agent & LangGraph Inventory: ${fileName}`,
    '',
    `- **Format:** ${parsed.meta.format}`,
    `- **Entries:** ${parsed.stats.rowCount}`,
    `- **Errors:** ${parsed.stats.findingErrors}`,
    `- **Warnings:** ${parsed.stats.findingWarnings}`,
    '',
    '| Line | Scope | Name | Summary | Security | Risk |',
    '| ---: | :--- | :--- | :--- | :--- | :--- |',
  ];
  for (const r of parsed.rows) {
    out.push(`| ${r.line} | ${r.scope} | \`${r.name}\` | \`${r.value.replace(/\|/g, '\\|')}\` | ${r.security} | ${r.risk} |`);
  }
  out.push('');
  return out.join('\n');
}

module.exports = {
  detectFormat,
  inferProvider,
  findSecretHit,
  parseAgentConfig,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryCsv,
  buildInventoryMarkdown,
};
