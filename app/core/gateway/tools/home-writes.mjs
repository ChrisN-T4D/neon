import { validateAutomationSave, validateClimate } from '../../home/ha.mjs';
import { redact } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

// Fixed endpoints only. Every change uses the gateway's existing approval executor.
export function register({ ha, add, tools, approve, log }) {
  if (!ha) return;
  const json = (value) => redact(JSON.stringify(value, (k, v) => /^(?:password|token|access_token|api_key|authorization|secret|webhook_id)$/i.test(k) ? '[redacted]' : v, 2));
  add('ha_automation_editor', 'Read an automation configuration by its configuration id (the id field from ha_automation, NOT automation.entity_id). Returns config and version for ha_automation_save. For packages/includes returns editable:false: create a replacement with a NEW id and disable the old automation. Read-only.',
    { id: { type: 'string' } }, ['id'], async (a, caller) => { const result = await ha.editorAutomation(a.id); log(caller, 'ha_automation_editor', 'read', a.id, 'ok'); return { text: json(result) }; });
  function change(name, description, properties, required, validate, run, say) {
    add(name, description + ' Shows the owner an approval card before changing Home Assistant. End your turn after the card; wait for the result.', { ...properties, reason: { type: 'string' } }, required,
      async (a, caller) => {
        validate(a);
        const result = await approve(caller, name, a, null);
        log(caller, name, 'confirm', a.entity ?? a.id, 'asked', { askId: result.ev.id });
        return result;
      });
    const tool = tools.get(name); tool.tier = 'confirm';
    tool.approved = async (a, caller) => {
      validate(a); // Approval does not bypass validation or concurrency checks.
      const result = await run(a, caller);
      log(caller, name, 'approved', a.entity ?? a.id, 'ok');
      return json(result);
    };
    tool.say = (a) => ({ say: [say(a), ...(a.reason ? [a.reason] : [])] });
  }
  change('ha_climate_set', 'Set one thermostat HVAC mode (heat/cool/heat_cool/off/etc.) and/or target temperature directly. Use ha_entity for supported modes and min/max temperature; temperatures use Home Assistant configured units. For heat_cool use target_temp_low and target_temp_high. No Assist exposure required.',
    { entity: { type: 'string' }, hvac_mode: { type: 'string' }, temperature: { type: 'number' }, target_temp_low: { type: 'number' }, target_temp_high: { type: 'number' } }, ['entity'],
    validateClimate, (a, c) => ha.setClimate(c.user, a), (a) => `Set thermostat ${a.entity}:\n${json(a)}`);
  change('ha_automation_save', 'Create or replace a complete Home Assistant automation through its editor API (automations.yaml). First read ha_automation_editor. Pass its version as expected_version to update; pass null to create a NEW id. Makes a protected backup before saving and reads back afterward. Cannot overwrite package/include automations: create a replacement under a different id and use ha_automation_enabled to disable the old rules. Review overlapping schedules and verify loaded state afterward.',
    { id: { type: 'string' }, config: { type: 'object', description: 'Complete Home Assistant automation configuration; JSON equivalent of YAML, including alias, triggers, conditions, actions and mode, or use_blueprint.' }, expected_version: { type: ['string', 'null'], description: 'Version from ha_automation_editor, or null for creation.' } }, ['id', 'config', 'expected_version'],
    validateAutomationSave, (a, c) => ha.saveAutomation(c.user, a), (a) => `${a.expected_version === null ? 'Create' : 'Replace'} Home Assistant automation ${a.id}:\n${json(a.config)}`);
  change('ha_automation_enabled', 'Enable or disable ONE existing automation, including package/include automations. Disable conflicting summer rules when installing a replacement seasonal schedule; enabling does not trigger actions. Disabling also stops currently running actions.',
    { entity: { type: 'string' }, enabled: { type: 'boolean' } }, ['entity', 'enabled'],
    (a) => { if (!/^automation\.[a-z0-9_]+$/.test(a.entity ?? '') || typeof a.enabled !== 'boolean') bad('Give one automation.* entity and enabled boolean'); },
    (a, c) => ha.setAutomationEnabled(c.user, a.entity, a.enabled), (a) => `${a.enabled ? 'Enable' : 'Disable and stop'} ${a.entity}`);
}
