# AI Agent & LangGraph Viewer for VS Code

Inspect `langgraph.json`, `agents.yaml`, `tasks.yaml` and `crew.yaml` in VS Code without running Python, calling an LLM API or making any network requests. Multi-agent configs often hide hardcoded OpenAI or Anthropic API keys, unbounded `max_iter` loops, high temperatures on tool-calling agents, `allow_delegation: true` paired with shell or code execution tools, or `langgraph.json` HTTP servers without auth. This extension parses LangGraph and CrewAI configuration files statically in plain JavaScript with zero cloud calls.

![AI Agent & LangGraph Viewer showing agent-to-tool graph, model and temperature summary, and API key and prompt hygiene audit](images/screenshot.png)

## What it opens

- `langgraph.json` deployment manifests (`graphs`, `dependencies`, `env`, `python_version`, `store`, `checkpointer`, `http` CORS and `auth` paths).
- `agents.yaml` and `agents.yml` CrewAI agent specs (`role`, `goal`, `backstory`, `llm`, `model`, `temperature`, `tools`, `allow_delegation`, `max_iter`, `max_rpm`, `verbose`).
- `tasks.yaml` and `tasks.yml` CrewAI task specs (`description`, `expected_output`, `agent`, `tools`, `context`, `async_execution`, `output_file`).
- `crew.yaml` and `crew.yml` crew orchestration files (`process`, `agents`, `tasks`, `manager_llm`, `memory`, `planning`, `verbose`).
- Any matching file via the Command Palette or Explorer context menu (Open in AI Agent & LangGraph Viewer).
- Nothing to install, no Python or LangGraph CLI invoked, no cloud or network calls.

## The free part

- Config summary bar: shows format (`LangGraph Config`, `CrewAI Agents`, `CrewAI Tasks`, or `CrewAI Crew`), line count, total entries, graph and tool links, model and parameter entries, hygiene checks, and static findings.
- Entries table: lists every graph entrypoint, agent, task, dependency, or env setting with scope, model/target, hygiene posture, and finding status.
- Agent-to-Tool Graph view: maps each agent or LangGraph node to its bound tools, task dependencies, and delegation edges.
- Models & Parameters view: summarizes `llm` / `model`, provider inference, `temperature`, `max_tokens`, `max_iter` and `max_rpm` side by side.
- Prompt & Secret Hygiene view: flags hardcoded API keys (`sk-`, `sk-ant-`, `gsk_`, `hf_`, `AIza`, `xai-`), inline secrets in `env`, missing loop caps, high temperature (> 1.0), delegation with code/shell tools, and wildcard CORS or missing auth in `langgraph.json`.

## The Pro tools, with 1 free try

Pro adds the audit, diff and export steps: generate a Markdown agent-to-tool, model parameter, hardcoded API key and prompt hygiene audit for one config file or a folder, compare two LangGraph or CrewAI configs in Markdown, or export Markdown and CSV inventories locally. Your first try of each Pro tool is free. Zovo Pro is USD 19 once, and the team licence is USD 59.

## Why not plain text

Multi-agent YAML and JSON manifests spread tools, models, temperatures and prompt templates across hundreds of lines, making it easy to miss a hardcoded key or an uncapped delegation loop. A local visual inspector puts the agent-to-tool graph, model settings and hygiene findings on one screen.

## More tools by Zovo

See full docs and install options at [vscode.zovo.one/extensions/zovo-langchain-crewai-config-viewer/](https://vscode.zovo.one/extensions/zovo-langchain-crewai-config-viewer/), browse all Zovo VS Code extensions at [vscode.zovo.one](https://vscode.zovo.one/), or explore [Zovo Pro](https://vscode.zovo.one/pro/).
