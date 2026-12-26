import { parsePluginManifest, type DenotePlugin } from "@denote/plugin-sdk";
import manifestJson from "../plugin.json";
import { calendarQuery, readCalendarSettings } from "./calendar";
import { activateExternalCalendar, type ExternalCalendar } from "./externalSync";
import { errorText } from "./feed";

const plugin: DenotePlugin = {
  manifest: parsePluginManifest(manifestJson),
  async activate(context) {
    const calendar = context.capabilities.calendar;
    if (!calendar) {
      throw new Error("Calendar and daily notes requires the Calendar permission.");
    }
    const values = await context.settings.getAll();
    const settings = readCalendarSettings(values);
    let external: ExternalCalendar | null = null;
    context.subscriptions.add(
      calendar.register({
        id: "denote.calendar.main",
        title: "Calendar",
        views: ["dated", "created", "updated"],
        query: (request) => {
          const model = calendarQuery(request, settings);
          external?.rememberNotes(model);
          return model;
        },
      }),
    );
    try {
      external = await activateExternalCalendar(context, plugin.manifest, values.feedUrl);
    } catch (error) {
      context.logger.error("External calendars could not start. The calendar itself still works.", {
        error: errorText(error),
      });
    }
  },
};

export default plugin;
