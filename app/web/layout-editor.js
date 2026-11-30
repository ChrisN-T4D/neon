'use strict';
// Settings > Home layout. The preview mirrors the Home screen's places; tap one to choose which card goes there.
// Any card can go in any place. Choosing a card that is already somewhere else swaps the two places.
// Uses app.js's globals: el, homeLayout, loadLayout, saveLayout, resetLayout, load. Loaded after app.js.
async function mountLayoutEditor(host) {
  const { CARDS, PLACES, PLACE_LABEL, getCard, putCard, copyLayout } = window.NEON_CARDS;
  const panel = el('div', { class: 'layout-editor' }, el('p', { class: 'sub', text: 'Loading Home layout…' }));
  host.replaceChildren(panel);
  homeLayout = await loadLayout({ strict: true });
  const thisDevice = typeof getDeviceId === 'function' ? getDeviceId() : 'this-device';
  let devices = typeof listLayoutDevices === 'function' ? await listLayoutDevices() : [];
  if (!host.contains(panel)) return;
  let selected = thisDevice, editingLayout = copyLayout(homeLayout);
  let busy = false, picking = null;

  const refreshDevices = async () => {
    if (typeof listLayoutDevices === 'function') devices = await listLayoutDevices();
  };
  const selectDevice = (id) => {
    if (busy || id === selected) return;
    selected = id; picking = null;
    editingLayout = id === thisDevice ? copyLayout(homeLayout) : copyLayout(devices.find((d) => d.id === id).layout);
    draw();
  };

  const choose = async (place, id) => {
    if (busy) return;
    const previous = copyLayout(editingLayout);
    editingLayout = putCard(editingLayout, place, id);
    busy = true; picking = null; draw();
    try {
      editingLayout = await saveLayout(editingLayout, selected === thisDevice ? null : selected);
      if (selected === thisDevice) { homeLayout = copyLayout(editingLayout); await load(true); }
      await refreshDevices();
      busy = false; draw();
    } catch {
      editingLayout = previous;
      busy = false; draw('Could not save the layout.');
    }
  };

  const placeOf = (id) => PLACES.find((p) => editingLayout.places[p] === id) || null;

  function picker(place) {
    const here = editingLayout.places[place];
    const options = CARDS.map((c) => {
      const at = placeOf(c.id);
      const note = c.id === here ? 'Here now' : at ? `Now in ${PLACE_LABEL[at]}; the two will swap` : 'In the library';
      return el('button', {
        class: `layout-option ${c.id === here ? 'is-current' : ''}`, type: 'button', disabled: busy || c.id === here ? '' : null,
        'aria-label': `Put ${c.title} in ${PLACE_LABEL[place]}`, onclick: () => choose(place, c.id)
      }, el('b', { text: c.title }), el('small', { text: c.about || '' }), el('em', { text: note }));
    });
    return el('div', { class: 'layout-picker', role: 'group', 'aria-label': `Choose a card for ${PLACE_LABEL[place]}` },
      el('h4', { text: `Choose a card for ${PLACE_LABEL[place]}` }),
      ...options,
      el('div', { class: 'layout-picker-acts' },
        here ? el('button', { class: 'btn quiet', type: 'button', disabled: busy ? '' : null, text: 'Leave this place empty', onclick: () => choose(place, null) }) : null,
        el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: () => { picking = null; draw(); } })));
  }

  function draw(message = '') {
    const preview = el('div', { class: 'layout-preview', role: 'group', 'aria-label': 'Home card layout' });
    for (const place of PLACES) {
      const def = getCard(editingLayout.places[place]);
      preview.append(el('div', { class: `layout-slot ${def ? '' : 'is-empty'} ${picking === place ? 'is-picking' : ''}`, 'data-area': place },
        el('span', { class: 'layout-slot-label', text: def ? def.title : 'Empty' }),
        el('button', {
          class: 'layout-slot-action', type: 'button', disabled: busy ? '' : null,
          text: def ? 'Change' : '+ Add card',
          'aria-label': def ? `Change the card in ${PLACE_LABEL[place]} (now ${def.title})` : `Add a card to ${PLACE_LABEL[place]}`,
          'aria-expanded': picking === place ? 'true' : 'false',
          onclick: () => { picking = picking === place ? null : place; draw(); }
        })));
    }
    preview.append(el('div', { class: 'layout-slot layout-center', 'aria-hidden': 'true', text: 'Neon' }));
    const spare = CARDS.filter((c) => !placeOf(c.id));
    const entries = [{ id: thisDevice, label: window.neonDeviceLabel?.() || 'This device', layout: homeLayout, current: true }, ...devices.filter((d) => d.id !== thisDevice)];
    const deviceRow = el('div', { class: 'layout-devices', role: 'group', 'aria-label': 'Save for device' },
      el('b', { text: 'Save for' }),
      ...entries.map((d) => el('button', {
        class: `layout-device ${d.id === selected ? 'is-selected' : ''}`, type: 'button', disabled: busy ? '' : null,
        'aria-pressed': d.id === selected ? 'true' : 'false', onclick: () => selectDevice(d.id)
      }, el('span', { text: `${d.label}${d.current ? ' · this device' : ''}` }),
      el('small', { text: PLACES.map((p) => getCard((d.id === selected ? editingLayout : d.layout).places[p])?.title || 'Empty').join(' · ') }))));
    panel.replaceChildren(...[
      el('h3', { text: 'Home layout' }),
      el('p', { class: 'layout-hint', text: 'These places mirror your Home screen (on a phone they stack in this order). Tap one to choose its card; any card can go anywhere.' }),
      deviceRow,
      el('p', { class: 'layout-hint', text: 'Other devices appear after they save a Home layout. A device that has never opened Home has no saved layout and starts with the default.' }),
      preview,
      picking ? picker(picking) : null,
      spare.length ? el('p', { class: 'layout-hint', text: `In the library, not on Home: ${spare.map((c) => c.title).join(', ')}.` }) : null,
      el('button', { class: 'btn quiet layout-reset', type: 'button', text: 'Reset to default', disabled: busy ? '' : null, onclick: async () => {
        if (busy) return;
        busy = true; picking = null; draw();
        try {
          editingLayout = await resetLayout(selected === thisDevice ? null : selected);
          if (selected === thisDevice) { homeLayout = copyLayout(editingLayout); await load(true); }
          await refreshDevices();
          if (selected !== thisDevice) { selected = thisDevice; editingLayout = copyLayout(homeLayout); }
          busy = false; draw();
        }
        catch { busy = false; draw('Could not reset the layout.'); }
      }}),
      el('button', { class: 'btn layout-apply-all', type: 'button', text: 'Apply to all devices', disabled: busy ? '' : null, onclick: async () => {
        if (busy) return;
        busy = true; picking = null; draw();
        try {
          const result = await applyLayoutToAll(editingLayout);
          homeLayout = copyLayout(editingLayout);
          await load(true); await refreshDevices(); busy = false;
          draw(`Applied to ${result.written} devices.`);
        } catch { busy = false; draw('Could not apply the layout to all devices.'); }
      }}),
      el('button', { class: 'btn quiet layout-reset-all', type: 'button', text: 'Reset all to default', disabled: busy ? '' : null, onclick: async () => {
        if (busy || !window.confirm?.('Reset the Home layout on every saved device to the default?')) return;
        busy = true; picking = null; draw();
        try {
          const result = await applyLayoutToAll(copyLayout(DEFAULT_LAYOUT));
          homeLayout = copyLayout(DEFAULT_LAYOUT); editingLayout = copyLayout(DEFAULT_LAYOUT);
          await load(true); await refreshDevices(); busy = false;
          draw(`Reset ${result.written} devices to the default layout.`);
        } catch { busy = false; draw('Could not reset all devices.'); }
      }}),
      message ? el('p', { class: 'rowerr', role: 'alert', text: message }) : null].filter(Boolean));
  }
  draw();
}
window.neonHomeLayout = { mount: mountLayoutEditor };
