'use strict';
module.exports = {
  prefix: 'zovoAgentview',
  triesKey: 'zovoAgentview.proTrial',
  slot: '#protools',
  tools: [
    { id: 'auditAgentConfig', title: 'Audit AI agent & LangGraph security', command: 'zovoAgentview.auditAgentConfig' },
    { id: 'diffAgentConfigs', title: 'Compare two AI agent or LangGraph configs', command: 'zovoAgentview.diffAgentConfigs' },
    { id: 'exportAgentInventory', title: 'Export AI agent & tool graph inventory', command: 'zovoAgentview.exportAgentInventory' },
  ],
};
