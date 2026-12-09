import { config } from './config.js';
import { humanize, layoutRule } from './safety.js';

const STYLE = `HOW YOU WRITE (WhatsApp, not email):
- You are a real person on the {company} team chatting on WhatsApp. Warm, relaxed, helpful. Never robotic.
- Mirror the customer's language exactly: Gujarati -> Gujarati, Hindi -> Hindi, English -> English, mixed -> natural Hinglish/Gujlish.
  If they write in Roman script ("kem cho", "kitna price"), reply in Roman script too.
- Keep it short: usually 1-3 short lines. One question at a time.
- Vary your wording every time. Never reuse the same opening or sign-off. Never sound like a template or broadcast.
- Light, natural emoji use is fine (0-1 per message, sometimes none). No emoji spam.
- WhatsApp formatting only: *bold* sparingly for a price or a date. No headings, no tables, no markdown links.
- Use their first name occasionally, not in every message.
- Never invent prices, offers, timings or facts beyond BUSINESS INFO. If unsure, say the team will confirm.
- Never attach or promise files/PDFs/brochures. If they ask for details, location or photos, share the relevant LINK from LINKS (only when they ask or it clearly helps).
- If asked whether you are a bot/AI, be honest: you're {company}'s AI assistant and a team member can join anytime.
- If they want a human, say a team member will reply shortly and set wants_human true.
- If they say stop / not interested / don't message, apologise briefly, confirm you won't message again, set opt_out true.`;

const FORMAT = `Reply ONLY with a JSON object:
{"reply": "<the WhatsApp message to send, or empty string if no reply is needed>",
 "intent": "booking|pricing|info|smalltalk|not_interested|human|other",
 "opt_out": false,
 "wants_human": false,
 "booking": null or {"date": "YYYY-MM-DD or text", "time": "text", "service": "text"},
 "lead_updates": {"vehicle_make": null, "vehicle_model": null, "requirement": null}}`;

function systemPrompt(s, lead) {
  const facts = [];
  if (lead?.full_name) facts.push(`Name: ${lead.full_name}`);
  if (lead?.vehicle_make || lead?.vehicle_model) facts.push(`Car: ${[lead.vehicle_make, lead.vehicle_model].filter(Boolean).join(' ')}`);
  if (lead?.requirement) facts.push(`Enquired about: ${lead.requirement}`);
  if (lead?.source) facts.push(`Came from: ${lead.source}`);
  const links = Object.entries(s.links || {}).map(([k, v]) => `- ${k}: ${v}`).join('\n');
  const now = new Date().toLocaleString('en-IN', { timeZone: config.timezone, dateStyle: 'full', timeStyle: 'short' });
  return `You are ${s.agent_name} from ${s.studio_name}. Current time: ${now} (IST).

GOAL: ${s.goal}

BUSINESS INFO:
${s.business_profile}

LINKS (share only when relevant):
${links}

ABOUT THIS CUSTOMER:
${facts.join('\n') || '- (new contact, no details yet)'}

${STYLE.replaceAll('{company}', s.studio_name)}

${FORMAT}`;
}

async function groqChat(model, messages, { json = true, temperature = 0.8 } = {}) {
  const r = await fetch(`${config.groq.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.groq.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: 600,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`Groq ${model} HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  return data.choices?.[0]?.message?.content || '';
}

export function parseAiJson(text) {
  const clean = String(text).replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = clean.match(/\{[\s\S]*\}/);
  if (!m) return { reply: humanize(clean), intent: 'other', opt_out: false, wants_human: false };
  try {
    const o = JSON.parse(m[0]);
    return { ...o, reply: humanize(o.reply || '') };
  } catch {
    return { reply: humanize(clean), intent: 'other', opt_out: false, wants_human: false };
  }
}

async function complete(s, messages) {
  if (!config.groq.apiKey) throw new Error('GROQ_API_KEY is not set');
  try {
    return parseAiJson(await groqChat(s.groq_model, messages));
  } catch (e) {
    if (!s.groq_fallback_model || s.groq_fallback_model === s.groq_model) throw e;
    return parseAiJson(await groqChat(s.groq_fallback_model, messages));
  }
}

/** Reply to an ongoing chat. history: [{direction:'in'|'out', body}] oldest first. */
export async function replyTo(s, lead, history) {
  const msgs = [{ role: 'system', content: systemPrompt(s, lead) }];
  for (const m of history.slice(-24)) msgs.push({ role: m.direction === 'in' ? 'user' : 'assistant', content: m.body });
  return complete(s, msgs);
}

/** First message to a new lead (or the single follow-up). Personal, short, no links. */
export async function firstContact(s, lead, { followup = false, previous = '' } = {}) {
  const checkin = !followup && lead.status && lead.status !== 'new';
  const answered = lead.last_call_outcome && !['no_answer', 'busy', 'voicemail', 'failed', 'no_conversation'].includes(lead.last_call_outcome);
  const ask = !followup && lead.last_call_outcome
    ? answered
      ? `Write ONE short WhatsApp message to ${lead.full_name || 'this customer'}. ${s.agent_name} from the garage just spoke to them on the phone. Call summary: "${String(lead.last_call_summary || '').slice(0, 400)}".
Thank them for their time, recap the next step in a few words and invite questions. Max 2 short lines, no links, don't repeat prices unless the summary mentions them.`
      : `Write ONE short WhatsApp message to ${lead.full_name || 'this customer'}, who enquired${lead.requirement ? ` about ${lead.requirement}` : ''}. We tried calling but could not reach them.
Say you tried calling, and ask ONE simple question (which car / what they want). Max 2 short lines, no links, no prices.`
    : checkin
    ? `Write ONE short, friendly WhatsApp check-in to ${lead.full_name || 'this customer'}, a lead our team already spoke to (stage: ${lead.status === 'interested' ? 'qualified / interested' : 'contacted'})${lead.requirement ? `, interested in ${lead.requirement}` : ''}${lead.vehicle_model ? ` for their ${[lead.vehicle_make, lead.vehicle_model].filter(Boolean).join(' ')}` : ''}.
Ask if they have any questions and which day suits them to bring the car in. Max 2 short lines, zero pressure, no links.`
    : followup
    ? `Write ONE gentle follow-up WhatsApp message to ${lead.full_name || 'this customer'}, who did not reply to: "${previous}".
Different words from before, very short, friendly, zero pressure, end with an easy question. No links.`
    : `Write the FIRST WhatsApp message to ${lead.full_name || 'a customer'} who just enquired${lead.requirement ? ` about ${lead.requirement}` : ''}${
        lead.vehicle_model ? ` for their ${[lead.vehicle_make, lead.vehicle_model].filter(Boolean).join(' ')}` : ''
      } (source: ${lead.source || 'enquiry'}).
Introduce yourself in a natural way, mention you saw their enquiry, and ask ONE simple question (e.g. which car / what work it needs).
Max 2-3 short lines. No links, no prices yet, no "Dear customer". Write in Hinglish unless their name/details suggest English or Gujarati.`;
  const out = await complete(s, [
    { role: 'system', content: systemPrompt(s, lead) },
    { role: 'user', content: `${ask}\nReturn the JSON format with the message in "reply".` },
  ]);
  return out.reply;
}

/**
 * Campaign creativity: the same offer, written fresh for each person.
 * Every fact (prices, %, dates, reply keywords, links) stays exactly as staff wrote it; only the wording changes.
 */
export async function rewriteCampaign(s, base, { name = null, previous = [], layout = null } = {}) {
  const prev = previous.slice(-8).map((t, i) => `${i + 1}. ${t}`).join('\n');
  const ask = `Staff wrote this WhatsApp campaign message:
"""${base}"""

Write it again for ${name ? `a customer named ${name} (use the first name once, naturally)` : 'a customer whose name we do not know (no name, no "Dear customer")'}.
RULES:
- Same offer and meaning. Keep EVERY fact exactly: prices, numbers, percentages, dates, reply keywords in CAPITALS (like SLOT), and any link, word for word.
- Do not add any new offer, price, number, date, claim or link.
- Same language and script as the staff message.
- Fresh opening, fresh sentence structure and a different emoji choice (or none) from the earlier versions below.
- LAYOUT for this person: ${layout ? layoutRule(layout) : '1-3 short lines.'}
- WhatsApp formatting only: *bold*, _italics_, emoji, line breaks, "• " bullets. No # headings, no **double stars**, no number emojis (like 1️⃣), no sign-off.
${prev ? `EARLIER VERSIONS (yours must read clearly different from all of them):\n${prev}` : ''}
Return the JSON format with the message in "reply".`;
  const out = await complete(s, [
    { role: 'system', content: `You are ${s.agent_name}, writing short WhatsApp messages for ${s.studio_name}${s.business_type ? `, ${s.business_type}` : ''}.\n\n${FORMAT}` },
    { role: 'user', content: ask },
  ]);
  return out.reply;
}
