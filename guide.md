# Calendar and daily notes

## Purpose

Browse a local month calendar and agenda, find notes associated with a date, and
create or open daily notes as ordinary Markdown. It also provides separate
Created and Last updated views for ordinary notes. Requires Denote 0.6.0 or newer.

Optionally, it reads the events of one external calendar from its iCalendar
feed, shows them in a sidebar view, adds a day's events to a note, and copies
dated notes as iCalendar text for other calendar applications.

## Enablement and permissions

Disabled by default. Enable **Calendar and daily notes** under
**Settings -> Plugins -> Productivity** and approve its permissions.

- **Calendar** supplies vault-relative Markdown paths, titles, and bounded
  leading YAML frontmatter and filesystem dates to an isolated local worker.
  The host owns the calendar UI and may create a missing daily note only after
  your explicit action. Existing notes are never overwritten.
- **Commands** adds the four commands described under Usage to the command
  palette. Nothing external happens outside these commands.
- **Sidebar** shows the plain-text **External events** view.
- **Note events** reports the paths of notes you open, edit, save, or close, so
  a command can act on the note you opened or edited last. No note text is sent.
- **Network** allows HTTPS requests to these hosts only: `calendar.google.com`,
  `*.icloud.com`, `outlook.office365.com`, `outlook.live.com`, `*.fastmail.com`,
  `*.proton.me`, `*.nextcloud.com`, and `*.ts.net`. No request is made until a
  feed address is set and you run **Calendar: refresh external events**. A
  redirect is followed only to another of these hosts.
- **Workspace write** reads and saves one note, only while **Calendar: add
  today's external events to the current note** runs, and only changes the
  block between its two markers.
- **Clipboard write** places text on the clipboard, only while **Calendar: copy
  dated notes as iCalendar** runs.

The feed address is stored as a sensitive setting. Only its host name appears
in the view, in errors, and in logs. Fetched events are kept in the plugin's
storage, which is outside vault encryption. Synchronization is one-way in each direction:
events are read from the feed and dated notes are copied out. There is no CalDAV
two-way sync and no automatic refresh while Denote is idle. There is no process,
clipboard-read, credential, or encryption-key access.

Version 0.3.0 adds permissions, so Denote asks for approval again. Until you
approve them, the calendar works as before and the external features stay off.

## Usage

Choose **Calendar** in the activity rail or **Show calendar** in the command
palette. **Month** shows dates and written note counts; **Agenda** lists dated
notes in the displayed month. Choose a listed note to open it normally.

Use **Dates** to select **Daily and dated**, **Created**, or **Last updated**.
The latter two are separate calendars of ordinary Markdown notes. Both exclude
notes marked `type: daily`, even after a move or rename, and legacy daily notes
matching the configured folder and filename. Selecting a day lists the notes
created or last updated that day. Both Month and Agenda work in every view;
activity views never offer a daily-note creation action.

Created uses the filesystem's creation/birth time, not first-opened time or
frontmatter. Last updated uses the latest filesystem modification time, not a
history of edits or the last time a note was opened. Saved changes and external
refreshes update these views. Missing creation times are reported and left
unmarked, never replaced with modification time or today's date.

Denote retains an observed original creation time in local metadata through
atomic saves, revision restores, and encryption. Renames/moves retain that
metadata; deletion clears it. File copies, external replacements, and restored
deleted content use the filesystem information available. Encryption/decryption
preserve modification times because they do not edit the note's text.

Select a date, then choose **Create daily note** or **Open daily note**. The exact
vault-relative destination appears below the action. Missing folders are created
only with a new daily note. The command palette also offers **Open today's daily
note**. A new note contains portable frontmatter and a plain date heading:

```markdown
---
type: daily
date: 2026-09-01
---

# 2026-09-01
```

Existing files are never rewritten to add this marker.

Arrow keys move by day or week in the month grid. Home/End move within a week;
Page Up/Down change month, and Shift-Page Up/Down change year. Tab leaves the grid.
Selecting dates, changing months, or enabling the plugin never creates notes.

Display dates and weekday names follow your locale. The week starts according to
your locale where the runtime supports that information, otherwise on Monday.
Stored filenames use ASCII Gregorian date tokens. Selected dates stay date-only
identities, so changing time zone or crossing daylight-saving time does not move
a selected note. **Today** uses your current local date when invoked. Activity
timestamps are grouped in the current local time zone; changing zones updates
their day assignments without moving the selected calendar date.

Other Markdown notes can opt into the calendar with YAML frontmatter:

```markdown
---
date: 2026-09-01
---
# Planning
```

The optional top-level `date` must be a valid `YYYY-MM-DD` scalar; quotes are
allowed. Timestamps, aliases, custom tags, duplicate keys, and invalid dates are
not interpreted as dates. No metadata is required in ordinary notes or legacy
daily notes.
Configured daily filenames take precedence over metadata.

### External events

Copy the iCalendar (`.ics`) address that your calendar service offers for
sharing a calendar by link, paste it into **Calendar feed address** in the
plugin settings, and save. Anyone who has this address can read the calendar,
so treat it as a secret.

Run **Calendar: refresh external events** from the command palette. The plugin
fetches the feed once, keeps the events from 30 days back to 180 days ahead, and
shows the next 14 days in the **External events** sidebar view, grouped by day,
with times in your system time zone. The view also shows the time of the last
refresh, a note when the events are more than a day old, and the result or error
of the last command. After a restart the view shows the stored events without a
request. Run the command again whenever you want newer events.

Repeating events are expanded for daily, weekly, monthly, and yearly rules with
an interval, a count, an end date, weekdays, days of the month, and months.
Changed, excluded, and cancelled occurrences are honoured. An event with a rule
the plugin cannot expand is shown once, and the view says so.

**Calendar: add today's external events to the current note** acts on the
Markdown note you opened or edited last. It inserts a list between two markers,
or replaces the list that is already there:

```markdown
<!-- denote-calendar:external-events:start -->
- All day: Offsite
- 09:30-10:00 Team standup (Room 4)
<!-- denote-calendar:external-events:end -->
```

Without markers the block is added at the end of the note after one blank line.
Everything outside the markers is kept exactly. Text inside them is replaced on
the next run, so write your own notes outside. If the note has `date:
YYYY-MM-DD` in its frontmatter, the events of that date are used instead of
today's.

**Calendar: clear external events** removes the stored events and empties the
view. The feed address stays in the settings.

### Copy dated notes as iCalendar

Open **Calendar** with **Daily and dated** selected, then run **Calendar: copy
dated notes as iCalendar**. The daily and dated notes of the dates shown last
are copied to the clipboard as all-day events. Paste the text into a file ending
in `.ics` and import that file in your calendar application. Each note keeps the
same event identifier on every copy, so importing again updates instead of
duplicating where the application supports it.

## Settings

- **Daily-note folder:** defaults to `Daily`; use a vault-relative folder such as
  `Journal/Days`, or leave empty for the vault root.
- **Filename format:** defaults to `YYYY-MM-DD`. Include `YYYY`, `MM`, and `DD`
  exactly once, omit the `.md` extension, and use `-`, `_`, `.`, or spaces as
  separators. Put literal text in brackets, such as `[Day-]DD.MM.YYYY`.
- **Include date metadata:** enabled by default. Turn off to use daily filenames
  alone for ordinary dated notes. Explicitly marked daily notes still use their
  date field. Created and Last updated always use filesystem dates instead.

- **Calendar feed address:** empty by default. The secret iCalendar address of
  one external calendar, starting with `https://` or `webcal://`, on one of the
  hosts listed under Enablement and permissions. It is shown masked and is
  requested only by **Calendar: refresh external events**.

Paths must be portable, relative, and outside `.denote` and `.git`. Save settings
to restart the provider. Changing settings never renames or migrates files.

## Disable behavior

Disabling stops the worker, withdraws the calendar, the commands, and the
External events view, and deletes its downloaded executable package and cached
archives. Settings, including the feed address, and the stored external events
remain until you choose **Delete saved data**. Notes and folders are never
removed or changed, and a block added to a note stays as ordinary Markdown.
Vault switching and locking discard derived data and stop the worker; an enabled
plugin starts fresh for the current unlocked vault.

## Troubleshooting

Correct an invalid folder or filename format in plugin settings, then enable
again. Invalid frontmatter is reported without changing the original note.
Use **Refresh current vault** when files changed outside Denote. A failed query
offers **Retry calendar**, while ordinary Markdown editing remains available.

Queries cover at most 42 dates, 5,000 note paths, 8 KiB of frontmatter per note,
and 2 MiB of document data. Results show at most 100 notes per date and 1,000
notes overall. Limits and unavailable metadata are reported, never presented as
a complete calendar. Activity views also omit notes whose daily-note metadata
cannot be read safely, rather than risk including a daily note. The native create-or-open operation still checks disk and
opens an existing daily note instead of replacing it.

Locked encrypted vaults cannot create or expose note content. New notes in an
unlocked encrypted vault are written directly as ciphertext. Symlinks, vault
escapes, internal paths, and a directory occupying a note path are refused.

External calendar errors appear in the External events view and as the error of
the command:

- **The calendar feed host is not supported:** only the hosts listed under
  Enablement and permissions can be requested. A calendar on another host
  cannot be read yet.
- **The address must start with https://:** replace `http://` with `https://`.
  `webcal://` is accepted and requested over HTTPS.
- **The feed was refused or not found (HTTP 401, 403, 404, 410):** the secret
  address was probably reset. Copy it again from your calendar service.
- **The address did not return an iCalendar file:** the address opens a web
  page, often a sign-in page. Use the `.ics` address and share the calendar by
  link.
- **No current note:** open or edit a Markdown note, then run the command again.
- **A start marker without an end marker:** add the end marker or remove the
  start marker. The plugin does not guess where the block ends.
- **This command needs a permission:** approve the permissions of the plugin
  again under **Settings -> Plugins**.
- **Open Calendar once, then run this command again:** the export uses the dates
  that Calendar showed last in this session.

Events are not refreshed in the background. A feed may hold at most 5 MiB and
5,000 events, a refresh keeps at most 20,000 occurrences, and about 240 KiB of
them fit into plugin storage. When a limit is reached, the latest events are
left out and the view says so. An unknown time zone name is read in your system
time zone, with a notice. Events appear in the sidebar view, not in the month
grid.
