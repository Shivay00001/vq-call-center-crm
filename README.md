# VQ Call Center CRM

Built by [VisionQuantech](https://visionquantech.com) — AI agents, apps & tools for small businesses.

Offline, single-page call-center CRM for small teams. No backend, no accounts,
no paid APIs — everything is stored in the browser's `localStorage`.

## Run it

```bash
cd vq-call-center-crm
python3 -m http.server 8123
# open http://localhost:8123
```

Works fully offline once loaded (no CDN dependencies).

## Features

- **Contacts** — status pipeline (New → Attempted → Connected → Converted / DNC),
  search, status + tag filters, inline status editing, notes & tags, bulk delete.
- **Screen-pop drawer** — click any contact for instant history: past calls,
  notes, tags, open callbacks.
- **Call logging with dispositions** — Answered, Busy, No Answer, Voicemail,
  Callback Scheduled, Not Interested, Wrong Number, DNC Request, Missed.
  Dispositions auto-advance the contact status; "DNC Request" adds the number
  to the DNC list; "Callback Scheduled" auto-creates a reminder.
- **Demo dialer (honest)** — the call panel does NOT place calls. It gives you a
  `tel:` link to dial on your own phone, a talk-time timer, and a one-click
  outcome-logging form. Labelled as simulated in the UI.
- **Power dialer queue** — build a filtered queue (statuses, tag, skip recently
  called), work it top-to-bottom with per-contact cards, DNC numbers excluded.
- **Callbacks & reminders** — schedule with date/time, overdue banner +
  header badge, complete / reschedule / delete.
- **Agent dashboard** — calls today, talk time, connection rate, pending &
  overdue callbacks, missed calls, pipeline counts, disposition chart, recent
  activity.
- **Call log** — filterable by disposition / direction / date / text, CSV export.
- **DNC list** — add/remove; outbound dialing to DNC numbers is blocked
  everywhere (contact rows, queue builder, dialer panel).
- **CSV import/export** — contacts import with preview + dedupe by phone,
  contacts & call-log export.
- **Sample data** — optional seeded demo data, clearly tagged `sample` and
  removable in one click from the Data tab.

## Data model (localStorage key `vq_cc_crm_v1`)

`contacts[]`, `calls[]` (each with disposition, duration, direction, agent),
`callbacks[]`, `dnc[]`. See `store.js` for the full schema and pure-logic API.

## Files

- `index.html` — page skeleton & tab layout
- `styles.css` — dark UI theme
- `store.js` — DOM-independent data layer (also `require()`-able in Node for tests)
- `app.js` — UI wiring