// Which of Home Assistant's own MCP tools Neon offers, and how. Home Assistant only offers the entities the owner exposed to assistants (that
// list is the wall); on top of it, anything that names a door, garage, lock or cover asks first. Your own HA scripts and intents (a family
// to-do script, a phone alarm) are added in modules.json, homeAssistant.extraTools: { "<HA tool name>": { "as": "ha_<name>", "tier": "read|safe",
// "approveIf": "<regex>" } }. They can never replace a built-in, and a tool that writes cannot be made to run without the owner seeing it in the audit.
export const DOORS = 'garage|door|lock|cover|gate|alarm';
const safe = { tier: 'safe' }, gated = { tier: 'safe', approveIf: DOORS };

export const BUILTIN = {
  homeassistant__GetLiveContext: { as: 'ha_live_context' },
  intent__HassTurnOn: { as: 'ha_turn_on', ...gated }, intent__HassTurnOff: { as: 'ha_turn_off', ...gated },
  intent__HassSetPosition: { as: 'ha_set_position', tier: 'safe', approveIf: '.' }, intent__HassStopMoving: { as: 'ha_stop_moving', ...gated },
  climate__HassClimateSetTemperature: { as: 'ha_set_temperature', ...safe }, fan__HassFanSetSpeed: { as: 'ha_fan_speed', ...safe },
  humidifier__HassHumidifierSetpoint: { as: 'ha_humidifier_setpoint', ...safe }, humidifier__HassHumidifierMode: { as: 'ha_humidifier_mode', ...safe },
  media_player__HassMediaPause: { as: 'ha_media_pause', ...safe }, media_player__HassMediaUnpause: { as: 'ha_media_play', ...safe },
  media_player__HassMediaNext: { as: 'ha_media_next', ...safe }, media_player__HassMediaPrevious: { as: 'ha_media_previous', ...safe },
  media_player__HassSetVolume: { as: 'ha_set_volume', ...safe }, media_player__HassSetVolumeRelative: { as: 'ha_volume_relative', ...safe },
  media_player__HassMediaPlayerMute: { as: 'ha_mute', ...safe }, media_player__HassMediaPlayerUnmute: { as: 'ha_unmute', ...safe },
  media_player__HassMediaSearchAndPlay: { as: 'ha_media_play_search', ...safe },
  vacuum__HassVacuumStart: { as: 'ha_vacuum_start', ...safe }, vacuum__HassVacuumReturnToBase: { as: 'ha_vacuum_dock', ...safe }, vacuum__HassVacuumCleanArea: { as: 'ha_vacuum_clean_area', ...safe },
  intent__HassCancelAllTimers: { as: 'ha_cancel_timers', ...safe },
};

// -> { allow, problems }: the built-ins plus every valid extra; a bad extra is skipped and named in problems (startup prints them).
export function haAllowList(extraTools = {}) {
  const allow = { ...BUILTIN }, problems = [], used = new Set(Object.values(BUILTIN).map((t) => t.as));
  for (const [name, t] of Object.entries(extraTools ?? {})) {
    const why = !/^[A-Za-z0-9_]{1,80}$/.test(name) ? 'bad tool name' : BUILTIN[name] ? 'is built in' : !t || typeof t !== 'object' ? 'needs { as, tier }'
      : !/^ha_[a-z0-9_]{1,40}$/.test(t.as ?? '') ? 'as must look like ha_family_whats_due' : used.has(t.as) ? `${t.as} is already taken`
      : !['read', 'safe'].includes(t.tier ?? 'read') ? 'tier is read or safe' : null;
    let re = null; if (!why && t.approveIf != null) { try { re = String(t.approveIf); new RegExp(re); } catch { problems.push(`${name}: approveIf is not a valid pattern`); continue; } }
    if (why) { problems.push(`${name}: ${why}`); continue; }
    allow[name] = { as: t.as, tier: t.tier ?? 'read', ...(re ? { approveIf: re } : {}) }; used.add(t.as);
  }
  return { allow, problems };
}
