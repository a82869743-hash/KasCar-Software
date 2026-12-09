// Client for the WhatsApp agent (../../whatsapp-agent), which runs as its own process on this server
// and holds the single Baileys WhatsApp connection. Every call carries the shared AUTOMATION_SECRET.
const axios = require('axios');

function agentConfigured() {
  return !!(process.env.AUTOMATION_SECRET || '').trim();
}

function agentUrl() {
  return (process.env.AUTOMATION_URL || `http://127.0.0.1:${process.env.AUTOMATION_PORT || 4100}`).replace(/\/$/, '');
}

/** Call the agent. Resolves with the response body; rejects with err.status / err.message. */
async function agentRequest(method, path, body, { timeout = 20000 } = {}) {
  if (!agentConfigured()) {
    const e = new Error('WhatsApp agent is not set up (AUTOMATION_SECRET missing in backend/.env)');
    e.status = 503;
    throw e;
  }
  try {
    const res = await axios({
      method,
      url: `${agentUrl()}${path}`,
      data: body,
      timeout,
      headers: { 'x-automation-secret': process.env.AUTOMATION_SECRET.trim() },
    });
    return res.data;
  } catch (err) {
    const e = new Error(err.response?.data?.error || (err.code === 'ECONNREFUSED'
      ? 'WhatsApp agent is not running (start it with: pm2 start whatsapp-agent/ecosystem.config.cjs)'
      : err.message));
    e.status = err.response?.status || 503;
    throw e;
  }
}

/** Queue a customer text on the agent's outbox (saved first, sent as soon as WhatsApp is linked). */
async function queueAgentText(phone, text, source = 'crm') {
  return agentRequest('POST', '/gateway/send-text', { phone, text, source });
}

module.exports = { agentConfigured, agentUrl, agentRequest, queueAgentText };
