# Calendar and daily notes

Browse daily notes, calendars of notes created or last updated, and events from an external iCalendar feed.

This is an optional [Denote](https://github.com/denote-io/denote) plugin. Its
user guide is [guide.md](guide.md); Denote shows the same guide in
**Settings → Plugins**.

## Install

Enable **Calendar and daily notes** from **Settings → Plugins** in Denote. Denote
downloads the release archive pinned in its built-in catalog, verifies its size
and SHA-256 digest, and only then loads the plugin in an isolated worker.

## Development

Use the Node.js version in `.node-version`.

```bash
npm ci
npm run typecheck
npm test
npm run check     # manifest, guide, and import boundaries
npm run package   # build, verify, and write .plugin-artifacts/denote.calendar-<version>.tgz
```

`npm run dev` rebuilds `.plugin-dev/denote.calendar.tgz` on every change. Load it
in Denote Development from **Settings → Plugins → Load local plugin archive**.
Disable the local plugin before loading rebuilt bytes with the same ID.

The build uses the [Denote plugin SDK](https://github.com/denote-io/denote-plugin-sdk)
and its `denote-plugin` command. It produces a single self-contained worker
bundle and a reproducible archive with fixed file modes, no timestamps, and LF
text. The pinned Vite and Rolldown versions keep archive bytes stable.

## How it works

`src/index.ts` registers the calendar provider and starts the external calendar
part. `src/calendar.ts` answers the host's calendar queries from the note
metadata the host supplies. The rest is pure and tested on its own:

- `src/icalendar.ts` reads an iCalendar (RFC 5545) feed and writes one. The
  parser unfolds lines, reads parameters and escapes, resolves UTC, floating,
  and `TZID` times, expands repeating events, and applies `EXDATE`,
  `RECURRENCE-ID`, and cancellations. The writer produces all-day events with
  folded CRLF lines and identifiers derived from the note path and date.
- `src/recurrence.ts` expands `RRULE` for daily, weekly, monthly, and yearly
  rules. A rule with an unsupported part makes the event non-repeating, with a
  notice.
- `src/civilTime.ts` does calendar arithmetic and time-zone math with
  `Intl.DateTimeFormat`. `src/windowsZones.ts` maps the Windows zone names that
  Outlook writes to IANA zones.
- `src/feed.ts` checks the feed address against the hosts of the manifest's
  `network` permission, follows redirects only to those hosts, and keeps the
  address out of every message.
- `src/externalStore.ts` packs the occurrences into one stored value and drops
  the latest ones when they would not fit.
- `src/agenda.ts` builds the text of the External events view and the entries
  of one day. `src/noteBlock.ts` replaces the managed block of a note and
  escapes feed text. `src/currentNote.ts` tracks the note opened or edited last.
- `src/externalSync.ts` wires these to the host: four commands and one view.

External calendar data moves only inside a command:

1. **Calendar: refresh external events** requests the feed address from the
   settings, parses it, and stores the occurrences from 30 days back to 180 days
   ahead under one storage key. The view is drawn from that stored value, also
   after a restart.
2. **Calendar: add today's external events to the current note** reads the
   note, replaces the block between its markers, and writes it back with the
   version from the read.
3. **Calendar: copy dated notes as iCalendar** writes the notes of the most
   recent dated calendar query to the clipboard.

Activation makes no request and changes no note. Every optional capability is
checked on its own, so an approval that only covers **Calendar** keeps the
calendar working and leaves the external part off. Everything is bounded: 5 MiB
of feed text, 5,000 events, 20,000 occurrences, a step budget for repeating
events, and 240 KiB of stored data.

## Not yet possible

These parts of external calendar synchronization need host capabilities that
plugin API 1 does not have:

- **External events inside the month grid and agenda.** A calendar provider can
  only return notes for a date. It needs a calendar model that accepts entries
  that are not notes.
- **Background refresh.** Network requests are only allowed inside a command the
  user runs, and plugins have no timers. It needs a scheduled or startup task
  with network access.
- **Two-way sync.** Writing events back needs CalDAV, which uses the `PROPFIND`
  and `REPORT` request methods on a server the user chooses. It needs a network
  capability with those methods and hosts approved at run time instead of the
  fixed manifest list.
- **Calendars on other hosts.** The allowed hosts are fixed in the manifest, so
  a self-hosted calendar on its own domain cannot be requested. It needs the
  same user-approved hosts.
- **Saving an `.ics` file.** A plugin can only overwrite an existing note, so
  the export goes to the clipboard. It needs a capability to create or save a
  file.
- **Knowing the focused note.** Note events have no focus kind, so the plugin
  uses the note that was opened or edited last.

## Release

Published versions are immutable. To release a change:

1. Bump `version` in both `plugin.json` and `package.json`.
2. Merge to `main` with CI passing.
3. Run the **Release** workflow. It builds, verifies, and publishes
   `denote.calendar-<version>.tgz` as the `v<version>` release asset.
4. Update the plugin's entry in Denote's catalog to the new release so the
   application offers it.

## History

This plugin was developed in `plugins/calendar` of
[denote-io/denote](https://github.com/denote-io/denote), whose history for
this directory is preserved here. `releases.json` records every version
published from that repository, with its source commit there, original asset
URL, size, and SHA-256 digest.

[v0.2.3](https://github.com/denote-io/denote-calendar/releases/tag/v0.2.3) republishes the identical archive Denote
already offers (`56af8d2430e3dea1faee7bd96b4e3c1120fe1ed0c6cdb46ed61c9a57ea4a4db8`, 68793 bytes),
built from source commit `75937a627d157f7698703485a5cb686cab9bb576` in
denote-io/denote. The source of that version is unchanged from that commit.

CI rebuilds the current version and checks it matches the published archive byte for
byte, so a source change cannot ship without a version bump.

## License

[MIT](LICENSE)
