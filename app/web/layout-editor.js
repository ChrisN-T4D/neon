'use strict';
// Settings > Home layout. The preview mirrors the Home screen's places; tap one to choose which card goes there.
// Any card can go in any place. Choosing a card that is already somewhere else swaps the two places.
// Uses app.js's globals: el, homeLayout, loadLayout, saveLayout, resetLayout, load. Loaded after app.js.
async function mountLayoutEditor(host) {
  const { CARDS, PLACES, PLACE_LABEL, getCard, putCard, copyLayout } = window.NEON_CARDS;
  const panel = el('div', { class: 'layout-editor' }, el('p', { class: 'sub', text: 'Loading Home layout…' }));
  host.replaceChildren(panel);
  homeLayout = await loadLayout({ strict: true });
  if (!host.contains(panel)) return;
  let busy = false, picking = null;

  const choose = async (place, id) => {
    if (busy) return;
    const previous = copyLayout(homeLayout);
    homeLayout = putCard(homeLayout, place, id);
    busy = true; picking = null; draw();
    try {
      homeLayout = await saveLayout(homeLayout);
      await load(true);
      busy = false; draw();
    } catch {
      homeLayout = previous;
      busy = false; draw('Could not save the layout.');
    }
  };

  const placeOf = (id) => PLACES.find((p) => homeLayout.places[p] === id) || null;

  function picker(place) {
    const here = homeLayout.places[place];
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
      const def = getCard(homeLayout.places[place]);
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
    panel.replaceChildren(...[
      el('h3', { text: 'Home layout' }),
      el('p', { class: 'layout-hint', text: 'These places mirror your Home screen (on a phone they stack in this order). Tap one to choose its card; any card can go anywhere.' }),
      preview,
      picking ? picker(picking) : null,
      spare.length ? el('p', { class: 'layout-hint', text: `In the library, not on Home: ${spare.map((c) => c.title).join(', ')}.` }) : null,
      el('button', { class: 'btn quiet layout-reset', type: 'button', text: 'Reset to default', disabled: busy ? '' : null, onclick: async () => {
        if (busy) return;
        busy = true; picking = null; draw();
        try { homeLayout = await resetLayout(); await load(true); busy = false; draw(); }
        catch { busy = false; draw('Could not reset the layout.'); }
      }}),
      message ? el('p', { class: 'rowerr', role: 'alert', text: message }) : null].filter(Boolean));
  }
  draw();
}
window.neonHomeLayout = { mount: mountLayoutEditor };
