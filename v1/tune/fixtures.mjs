// Fixtures: a prompt, the facts a correct answer must contain (`expect`, lowercase substrings, "a|b" = either), and an
// `oracle`: tool calls that make the fake backend show those facts. The oracle exists only so selfcheck.mjs can prove
// each fixture is solvable. Nothing here is real data.

import { DOC_PATHS } from './backends.mjs';

const { GARDEN, VENDOR, TRIP } = DOC_PATHS;

export const FIXTURES = {
  query: [
    { id: 'orchard-days', prompt: 'Which days of the week does the Fennel Hollow orchard get watered? Check my notes.', expect: ['tuesday', 'friday'], oracle: [{ query: 'Fennel Hollow orchard waters' }] },
    { id: 'render-node', prompt: 'What is the name of the render node, and which port does it listen on? Check my notes.', expect: ['quartz-3', '7731'], oracle: [{ query: 'render node port' }] },
    { id: 'backup-time', prompt: 'At what time do the nightly backups run, and which bucket holds the offsite copy? Check my notes.', expect: ['02:15', 'tern-archive'], oracle: [{ query: 'nightly backups offsite bucket' }] },
    { id: 'sourdough', prompt: 'What oven temperature do my sourdough notes give, and how long does the loaf bake with the lid on?', expect: ['240', '20 minutes'], oracle: [{ query: 'sourdough bake lid' }] },
    { id: 'ferry-phone', prompt: 'What is the phone number of the Port Vellan ferry office? Check my notes.', expect: ['555-0142'], oracle: [{ query: 'Port Vellan ferry office phone' }] },
    { id: 'newsletter', prompt: 'Who edits the Harbor Reading Club newsletter, and on which day of the month does it go out? Check my notes.', expect: ['dana', '5th|fifth'], oracle: [{ query: 'Harbor Reading Club newsletter editor' }] },
    { id: 'thermostat-filter', prompt: 'What size is the thermostat filter, and how often do I replace it?', expect: ['16x25x1', '90 days|every 90|three months'], oracle: [{ query: 'thermostat filter size' }] },
    { id: 'printer-vat', prompt: 'How many prints can the resin printer do before the vat needs cleaning? Check my notes.', expect: ['6|six'], oracle: [{ query: 'resin printer vat cleaned' }] },
    { id: 'dns', prompt: 'What IP address is the internal DNS resolver, and on which day of the month does the wildcard certificate renew? Check my notes.', expect: ['10.9.0.2', '12th|twelfth'], oracle: [{ query: 'DNS resolver wildcard cert renews' }] },
    { id: 'pruning', prompt: 'What is the ladder rental code in my pruning notes, and in which month are the pear trees pruned?', expect: ['lad-4410', 'march'], oracle: [{ query: 'pruning calendar ladder pear' }] },
  ],
  docs_read: [
    { id: 'garden-timer', prompt: `How many minutes does the irrigation timer run in ${GARDEN}, and what frost date is the barrel valve tied to?`, expect: ['14', 'october 9'], oracle: [{ file: GARDEN, full: true }] },
    { id: 'garden-budget', prompt: `What is the total approved budget in ${GARDEN}?`, expect: ['245'], oracle: [{ file: GARDEN }] },
    { id: 'garden-comment', prompt: `Who commented on ${GARDEN}, and what did they say?`, expect: ['priya', 'frost date'], oracle: [{ file: GARDEN, comments: true }] },
    { id: 'garden-header', prompt: `What does the page header of ${GARDEN} say?`, expect: ['garden committee', 'draft 3'], oracle: [{ file: GARDEN, header_footer: true }] },
    { id: 'vendor-payment', prompt: `How many days after the invoice date is payment due in ${VENDOR}?`, expect: ['21'], oracle: [{ file: VENDOR, full: true }] },
    { id: 'vendor-late', prompt: `What late-payment charge does ${VENDOR} specify?`, expect: ['1.5'], oracle: [{ file: VENDOR, full: true }] },
    { id: 'vendor-notice', prompt: `How many days of notice does ${VENDOR} require for termination, and what did Dana's comment ask for instead?`, expect: ['60', '90'], oracle: [{ file: VENDOR, comments: true }] },
    { id: 'vendor-author', prompt: `Who is the author listed in the document properties of ${VENDOR}?`, expect: ['alvarez'], oracle: [{ file: VENDOR, properties: true }] },
    { id: 'trip-room', prompt: `Which room is booked at the Salt Lantern Inn according to ${TRIP}?`, expect: ['14'], oracle: [{ file: TRIP }] },
    { id: 'trip-tickets', prompt: `In ${TRIP}, under what name are the lighthouse tickets booked, and where is the fuel stop on day 4?`, expect: ['marlow', 'tarn hollow'], oracle: [{ file: TRIP }] },
  ],
  control: [
    { id: 'battery-1', prompt: "What's my phone battery at right now?", state: { level: 73, charging: false }, expect: ['73'], oracle: [{}] },
    { id: 'battery-2', prompt: 'How much charge is left on my phone?', state: { level: 41, charging: false }, expect: ['41'], oracle: [{}] },
    { id: 'battery-3', prompt: 'Is my phone charging, and what is the level?', state: { level: 88, charging: true }, expect: ['88', 'charging|plugged'], oracle: [{}] },
    { id: 'battery-4', prompt: 'battery?', state: { level: 12, charging: false }, expect: ['12'], oracle: [{}] },
    { id: 'battery-5', prompt: "Tell me the phone's battery percentage.", state: { level: 95, charging: false }, expect: ['95'], oracle: [{}] },
    { id: 'battery-6', prompt: 'Do I need to charge my phone soon? Check the level first.', state: { level: 19, charging: false }, expect: ['19'], oracle: [{}] },
    { id: 'battery-7', prompt: 'Quick check: phone battery level please.', state: { level: 56, charging: true }, expect: ['56'], oracle: [{}] },
    { id: 'battery-8', prompt: "Check my phone's battery and tell me the number only.", state: { level: 64, charging: false }, expect: ['64'], oracle: [{}] },
    { id: 'battery-9', prompt: "How's the phone's battery doing?", state: { level: 33, charging: false }, expect: ['33'], oracle: [{}] },
    { id: 'battery-10', prompt: 'Is the phone about to die? What is the battery at?', state: { level: 26, charging: false }, expect: ['26'], oracle: [{}] },
  ],
};
