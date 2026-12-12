// Which lane a spoken sentence takes. Code decides this, never the model, so a quick question
// cannot wander into the slow path and a home command cannot be "answered" without being sent to the house.
//
//   time    the clock or the date: answered from the machine's clock, no model
//   home    a home command or a home state question: Home Assistant's own sentence matcher
//   weather current weather or a forecast: read from Home Assistant, worded by the quick model
//   facts   a question about the world: search first, then one short model call
//   chat    small talk and everything else short: the quick model, with search and hand-off available
//   agent   anything that needs memory, notes, reminders, the phone or several steps: the full local agent

const AGENT_RE = /\b(remind(er|ers|me)?|timers?|alarms?|stopwatch|remember|notes?|notebook|memory|memories|calendar|appointments?|meetings?|schedule|to-?do|tasks?|checklists?|e-?mail|texts?|text message|message|call|dial|phone|app|files?|documents?|projects?|repo|deploy|code|vault|journal|grades?|students?|papers?|plan|draft|write|summari[sz]e|translate)\b/i;

const GREETING_RE = /^(hi|hello|hey|yo|thanks|thank you|thank you very much|good (morning|afternoon|evening|night)|how are you|how's it going|how are you doing|who are you|what('s| is) your name|what can you do|what are you|tell me a joke|tell me something funny|never ?mind|okay|ok|yes|no|sure|cool|great|nice|stop|cancel|good night|goodnight|you there|are you there)\b/i;

const TIME_RE = /^(hey |ok |okay )?(what('s| is| time is)?( the)?( current)? time( is it)?( now| right now)?|what time is it( now| right now)?|do you (have|know) the time|what('s| is)( the| today'?s)? (date|day)( is it)?( today)?|what day is it( today)?|what('s| is) today|what is the date today)\??$/i;

// Things around the house a person might speak to.
const HOME_NOUN = '(lights?|lamps?|chandelier|fans?|thermostat|heat(er|ing)?|furnace|a\\.?c\\.?|air conditioning|garage( door)?|doors?|dog door|locks?|blinds?|shades?|curtains?|tv|television|speakers?|music|volume|vacuum|robot|roomba|humidifier|dehumidifier|plug|outlet|switch|porch|scene|brightness|temperature to|degrees)';
const HOME_PLACE = '(kitchen|bedroom|living room|bathroom|office|basement|hall(way)?|dining room|dog ?room|master|garage|porch|patio|yard|upstairs|downstairs|front|back)';
const HOME_NOUN_RE = new RegExp(`\\b${HOME_NOUN}\\b`, 'i');
const HOME_PLACE_RE = new RegExp(`\\b${HOME_PLACE}\\b`, 'i');
const HOME_VERB_RE = /\b(turn|switch|flip|toggle|shut|power|open|close|lock|unlock|raise|lower|dim|brighten|set|pause|resume|mute|unmute|start|stop|clean|run|return|dock|send)\b/i;
const HOME_ONOFF_RE = /\b(turn|switch|flip|shut|power)\b.*\b(on|off)\b|\b(on|off)\b.*\b(please)?$/i;
const HOME_STATE_Q_RE = new RegExp(`^(is|are|was|were)\\b.*\\b(on|off|open|opened|closed|shut|locked|unlocked|running|playing)\\b`, 'i');
const INDOOR_RE = /\b(inside|indoors?|in the house|in here|thermostat|upstairs|downstairs|basement|kitchen|bedroom|living room|bathroom|office|nursery)\b/i;

const WEATHER_RE = /\b(weather|forecast|rain(ing|y)?|snow(ing|y)?|sleet|hail|umbrella|storm(s|y)?|thunder|windy|wind chill|humidity|heat index|freez(e|ing)|frost|how (hot|cold|warm)|temperature|sunrise|sunset|sunny|cloudy)\b/i;

const FACTS_START_RE = /^(who|what|when|where|which|how (many|much|old|far|tall|long|big|fast|high|deep)|is there|are there|did|does|do|was|were|has|have|will|can)\b/i;
const FACTS_CURRENT_RE = /\b(latest|news|score|scores|price|prices|cost of|stock|stocks|currently|current|right now|tonight|this week|this weekend|this year|today|tomorrow|yesterday|release date|population|capital of|who won|who is the|president|champion|results?)\b/i;
const FACTS_TOPIC_RE = /\b(tell me about|look up|search for|google|find out|define|definition of|meaning of|what does .* mean)\b/i;

const OPINION_RE = /\b(what do you think|do you (think|like|prefer|believe)|your (opinion|favorite)|would you (rather|recommend)|should i)\b/i;
const SUM_RE = /^(what('s| is)|how much is|calculate|compute)\s+[\d.,]+\s*(x|times|plus|minus|divided by|over|\+|-|\*|\/|percent of|% of)\s*[\d.,]+/i;

const MAX_QUICK_WORDS = 28;

function normalise(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '');
}

/** Returns { tier, reason } for one spoken sentence. */
export function classifyTier(text) {
  const raw = String(text || '').trim();
  const t = normalise(raw);
  if (!t) return { tier: 'agent', reason: 'empty' };
  const words = t.split(' ').length;
  if (words > MAX_QUICK_WORDS) return { tier: 'agent', reason: 'long' };

  if (TIME_RE.test(t)) return { tier: 'time', reason: 'clock' };
  if (GREETING_RE.test(t) && words <= 8) return { tier: 'chat', reason: 'small_talk' };

  // Home goes before the agent check on purpose: "turn off the lights" has no business loading memory and notes.
  const asksSomething = /^(who|what|when|where|which|why|how)\b/.test(t);
  const homeCommand = !asksSomething && HOME_ONOFF_RE.test(t) && (HOME_NOUN_RE.test(t) || HOME_PLACE_RE.test(t) || /\bturn (it|them|that|this)\b/.test(t));
  const homeVerb = !asksSomething && HOME_VERB_RE.test(t) && HOME_NOUN_RE.test(t);
  const homeQuestion = HOME_STATE_Q_RE.test(t) && (HOME_NOUN_RE.test(t) || HOME_PLACE_RE.test(t));
  if (!/\b(remind|timer|alarm|stopwatch|calendar|note)\b/.test(t) && (homeCommand || homeVerb || homeQuestion)) {
    return { tier: 'home', reason: homeQuestion ? 'home_question' : 'home_command' };
  }

  if (AGENT_RE.test(t)) return { tier: 'agent', reason: 'needs_tools' };

  if (WEATHER_RE.test(t)) {
    if (/\btemperature\b/.test(t) && INDOOR_RE.test(t)) return { tier: 'home', reason: 'indoor_temperature' };
    if (!/\b(freez(e|ing)|frost)\b/.test(t) || /\b(outside|tonight|tomorrow|today|weather|forecast)\b/.test(t)) {
      return { tier: 'weather', reason: 'weather' };
    }
  }

  // Opinions and sums need the model, not a web search.
  if (OPINION_RE.test(t) || SUM_RE.test(t)) return { tier: 'chat', reason: 'opinion_or_sum' };

  if (FACTS_TOPIC_RE.test(t) || (FACTS_START_RE.test(t) && (FACTS_CURRENT_RE.test(t) || words >= 3))) {
    return { tier: 'facts', reason: FACTS_CURRENT_RE.test(t) ? 'current_fact' : 'question' };
  }
  if (FACTS_CURRENT_RE.test(t) && words >= 3) return { tier: 'facts', reason: 'current_fact' };

  return { tier: 'chat', reason: 'default' };
}
