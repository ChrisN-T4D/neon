---
name: room-organizer
description: Organize, tidy, declutter or inventory a room or a house with the room organizer tools (roomorg_*): an interview, photos read by the local model, a plan, then guided small steps. Read it whole before starting.
---
# Room organizer

Read this whole file when the owner (or anyone) asks to organize, tidy, declutter, inventory, or "figure out where things go". The tools below run roomorg.py (every command prints JSON) and see_photo.py. Methods: methods/*.md in this skill's folder (skill_get room-organizer, file methods/NAME.md).

Use the roomorg_* tools: they call roomorg.py and see_photo.py. roomorg_status = `status`; roomorg_next_question = the next unanswered interview question (`next-question`); roomorg_profile_set = `profile-set`; roomorg_room_state = `room-state`; roomorg_item_add / roomorg_item_update / roomorg_item_confirm / roomorg_items_import / roomorg_item_list; roomorg_export = `export` (a cloud engine gets an approval card first); roomorg_photo_start + roomorg_photo_result = see_photo.py in the background (it takes 30-60 s; start, then ask for the result); roomorg_cmd = every other command (room-set, spot-add, history-add, task-add, task-list, task-done, session-add, pick-method, profile-get, room-add).

## Hard rules
- Photos stay local. Only see_photo.py (the local vision model) looks at house photos. Photos are read from the room-organizer/photos folder in the workspace. Never attach a house photo to a cloud engine. A cloud engine may see only the text from `roomorg.py export` after the owner has approved it.
- Not a clinical tool. If answers suggest hoarding behavior or real distress, say plainly that organizing help may not be enough and suggest talking with someone qualified.
- One question at a time. Every question can be skipped ("not sure", "later"). Short messages. Never push on personal questions.
- Never guess silently: say what you are unsure of; corrections stick (`item-update`, then `confirm`).
- Do not start tidying until a plan exists and the owner picks where to begin.
- Stopping at any point counts as progress. Say so.

## Resume
At the start, run `roomorg.py status`. If a room exists, say in one sentence where it stands (state, what is next) and ask whether to continue. States: new, photographed, interviewed, planned, in progress, tidy. Set them with `room-state`.

## Pass 1: setup and planning (interview, then plan)
House level, once (store with `profile-set KEY VALUE`): who lives here, what matters most, time and energy, rough budget cap for bins and gear, rooms and areas, order to do them. Then the method questions, saved with these keys (house-wide, or `--room` for a room that differs):
- q1_energy: daily10 | weekend_hour | big_push
- q2_piles: dive | freeze
- q3_hard_part: deciding | doing
- q4_attachment: a_lot | some | little
- q5_history: did_not_last | never_started | cant_find
- q6_returns: yes | no
- q7_others: shared | alone
- q8_win: calm | find_fast | workspace | fewer_things | emergency_ready
- q9_support: with_me | alone
Ask them in plain words, one at a time, then map the reply to the closest value.

Per room, one room per sitting:
1. `room-add`. Ask for 2-6 photos: one wide, a few close-ups of messy spots, labels and expiry dates. Same angle, lights on, no flash.
2. For each photo run see_photo.py, then `items-import ROOM --photo PATH` with its items (pipe the items array to stdin). Show the draft back in short chunks. Set state `photographed`. The first answer can take a minute (model may load).
3. Frame questions, one at a time: what is permanent, what could move and where to, what is fully movable; what the spots are and what belongs in each (`spot-add --belongs`); anything fragile, sentimental, someone else's, off limits; who uses the room, pets, kids, limits (stairs, weight, reach). Fix items with `item-update`.
4. History: what was tried, what worked for a while, what made it fall apart, what is hated here (`history-add`).
5. Goal: what should this room be good at, and what is the first thing they would notice if it were better (`room-set --goal`).
6. Run `pick-method [--room R]`, read the top one or two method files, say why in one sentence, let them override (`room-set --approach`). The scoring is an untested hypothesis.
7. Break down: `task-add` for each step with `--effort-min` (sorting movable items small; moving furniture bigger; permanent items only flagged). Buy items get `--buy`. `task-list` shows 10/20/45-minute sessions and the need-to-buy list. Show it for corrections.
8. Set state `planned`.

## Pass 2: guided doing (a conversation)
1. Ask where to start: the smallest quick win, the highest-impact spot, or a spot tied to the top goal; or one they name.
2. Show a condensed view, then "Start". Give one atomic numbered step at a time. After each: done / skip / "that is not right". "More info" only when asked. Offer a timer if one is available (for example ha_phone_timer). `task-done ID` or `--skip`. State `in progress`.
3. Update the inventory as things move (`item-update --spot`, `--disposition`). Keep the buy list.
4. Close-out: ask for an after photo, what changed, what is next; `session-add`. Then ask: keep going, stop, or pick the next spot.
5. Later: `due` shows expiring items; a new photo of the same spot shows what changed. `where TEXT` answers "where is X".

## Style
Low energy, small steps, celebrate effort in plain words, no exclamation marks. Follow the method file's steps style. If they say they are tired, shrink the step.
