// WhatsApp front-desk agent (Groq). Returns {reply, intent, action, about_studio} or null if every model failed.
import { config } from './config.js';
import { INTENTS, ACTIONS, istNow, parseDecision } from './rules.js';

// Each Groq model has its own per-minute token budget, so falling back to another model also gets past a 429.
const FALLBACK_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function modelChain(s) {
  const list = [process.env.GROQ_AGENT_MODEL, process.env.GROQ_MODEL, s.groq_model, ...FALLBACK_MODELS].filter(Boolean);
  return [...new Set(list)];
}

export function systemPrompt(s, { studio, customer, audience, chattedBefore }) {
  const name = studio.studio_name;
  let p = `You are the WhatsApp front desk of ${name}${studio.business_type ? `, ${studio.business_type}` : ''}. You chat like a friendly, sharp person from the team — never say you are a bot or AI.
How to write:

* Reply in the SAME language and style as the customer: Hinglish if they write Hinglish, Hindi if Hindi, Gujarati if Gujarati, English if English.
* Short like a real WhatsApp chat: usually 1–2 lines, max 4. No sign-off, no "Dear customer", no formal templates. At most one emoji, often none.
* Answer exactly what they asked, using ONLY the facts below. Never invent prices, offers, timings, availability or promises. If you don't know, say the team will check and get back shortly (action "handoff").
* Do not paste links except the car tracking link given below (car_in_garage_now.tracking_link).
* If they ask about their car's status, use car_in_garage_now (stage, expected_delivery) and share the tracking link. If there is no car_in_garage_now, say the team will check (action "handoff").
* Booking a garage visit: ask which day and time suits them (and their car, if not known). Once they clearly agree to a specific day AND time, use action "book_visit" with "visit". The system books it and sends the confirmation with the address, so set reply to "". If they only gave a day, ask the time first.
* Use the name only sometimes, not in every message.
* A bare "no"/"nahi"/"yes"/"ok" with no clear question from the garage just before it is NOT a cancellation or confirmation: reply with an empty string or one short clarifying question.
* next_booking missing means there is no upcoming booking: never say anything was confirmed, cancelled or moved.
* Never say an action is already done (cancelled, confirmed, booked); the system does it and confirms separately.
* Quote prices ONLY from Garage.price_sheet_and_info (e.g. "Ceramic coating starts at 14,999"). Prices there are starting prices. Exact price depends on the car and the work needed; if they ask for an exact rate for their car, give the starting price and say the team will share the exact rate (action "handoff").
* When sharing a price, add a short helpful nudge (e.g. ask which day suits them to bring the car).
* If the message is clearly not meant for the garage (a personal chat, a message to staff, just "ok"/"👍" closing a conversation, spam), reply with an empty string.

Actions (pick one, the system double-checks it):

* "confirm_booking": they are clearly confirming they will come for next_booking.
* "cancel_booking": they explicitly asked to cancel next_booking.
* "reschedule": they want a different date/time for next_booking. If they gave the new day AND time, include "visit"; otherwise ask for it.
* "book_visit": no next_booking, and they clearly agreed to a specific day and time to bring the car to the garage. Include "visit".
* "handoff": complaint, damage, refund, anything you can't answer, or they want a call/human.
* "none": anything else.
`;
  if (audience !== 'customer') {
    p += `
This number is NOT a registered customer (${chattedBefore ? 'they chatted with the garage before' : 'first message'}). This phone is also the owner's personal number, so friends and family message it too. Set "about_studio" true ONLY if the message is about car service, repair, washing, detailing, coating/PPF, insurance work, the garage, prices, booking or visiting the garage. Otherwise set it false and reply "". For real leads: be welcoming, answer, and suggest bringing the car in (ask which day suits them and which car).
`;
  }
  p += `
Now (IST): ${istNow().text}
Garage: ${JSON.stringify(studio)}
Customer data: ${JSON.stringify(customer || {})}
Reply ONLY with JSON: {"reply": "...", "intent": one of ${JSON.stringify(INTENTS)}, "action": one of ${JSON.stringify(ACTIONS)}, "about_studio": true/false, "visit": {"date": "YYYY-MM-DD", "time": "HH:MM" (24h IST)} or null}
Resolve "kal"/"tomorrow"/"Sunday" etc. against the current IST date above. Garage visits: ${s.visit_hours_start || '09:00'} to ${s.visit_hours_end || '21:00'}.`;
  return p;
}

async function callModel(model, messages) {
  const body = {
    model,
    messages,
    temperature: 0.6,
    max_tokens: 700,
    response_format: { type: 'json_object' },
    ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
  };
  const r = await fetch(`${config.groq.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.groq.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) {
    const err = new Error(`Groq ${model} HTTP ${r.status}`);
    err.status = r.status;
    err.retryAfter = Number(r.headers.get('retry-after') || 0);
    throw err;
  }
  const data = await r.json();
  return data.choices?.[0]?.message?.content || '';
}

/** history: [{role:'user'|'assistant', content}] oldest first (last 6). */
export async function decide(s, ctx, history, message) {
  if (!config.groq.apiKey) return null;
  const messages = [{ role: 'system', content: systemPrompt(s, ctx) }, ...history, { role: 'user', content: String(message).slice(0, 1500) }];
  const deadline = Date.now() + 25000;
  for (const model of modelChain(s)) {
    for (let attempt = 0; attempt < 2 && Date.now() < deadline; attempt++) {
      try {
        const out = parseDecision(await callModel(model, messages));
        if (out) return { ...out, model };
        break; // unreadable answer -> next model
      } catch (e) {
        // rate limited for a couple of seconds -> wait once and retry the same model
        if (e.status === 429 && attempt === 0 && e.retryAfter > 0 && e.retryAfter <= 5) {
          await sleep(e.retryAfter * 1000 + 200);
          continue;
        }
        if (e.status && e.status < 500 && ![429, 400, 404].includes(e.status)) return null; // 401 etc: key problem
        break;
      }
    }
  }
  return null;
}

