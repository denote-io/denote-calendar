import type { PluginManifest, PluginNetworkCapability } from "@denote/plugin-sdk";

const MAX_REDIRECTS = 3;
const HIDDEN = "[address hidden]";

export type FeedAddress = { ok: true; url: string; host: string } | { ok: false; message: string };

/** The hosts of the manifest's network permission, which the host application enforces too. */
export function feedHosts(manifest: PluginManifest): string[] {
  return manifest.permissions.flatMap((permission) =>
    permission.capability === "network" ? permission.hosts : [],
  );
}

export function hostAllowed(host: string, patterns: readonly string[]): boolean {
  const name = host.toLowerCase();
  return patterns.some((entry) => {
    const pattern = entry.toLowerCase();
    if (!pattern.startsWith("*.")) return name === pattern;
    const suffix = pattern.slice(2);
    return name !== suffix && name.endsWith(`.${suffix}`);
  });
}

/**
 * Checks a feed address and turns webcal:// into https://. Messages name what
 * to change and never repeat the address, which holds a secret token.
 */
export function checkFeedAddress(input: string, hosts: readonly string[]): FeedAddress {
  const text = input.trim();
  if (text === "") {
    return {
      ok: false,
      message:
        'No calendar feed is set. Paste the secret iCalendar address of your calendar into "Calendar feed address" in the plugin settings, then run this command again.',
    };
  }
  let url: URL;
  try {
    url = new URL(text.replace(/^webcals?:\/\//i, "https://"));
  } catch {
    return {
      ok: false,
      message:
        'The calendar feed address is not a valid address. Paste the whole iCalendar address, starting with https://, into "Calendar feed address" in the plugin settings.',
    };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      message: `The calendar feed address must start with https:// or webcal://, not ${url.protocol}//. Change the start of the address in the plugin settings.`,
    };
  }
  if (!hostAllowed(url.hostname, hosts)) {
    return {
      ok: false,
      message: `The calendar feed host ${url.hostname} is not supported. Use a feed address on one of these hosts: ${hosts.join(", ")}.`,
    };
  }
  url.hash = "";
  return { ok: true, url: url.href, host: url.hostname };
}

/** Removes addresses, and the path and query of the feed itself, from text that will be shown or logged. */
export function hideAddresses(text: string, feedUrl?: string): string {
  let hidden = text.replace(/\b(?:https?|webcals?):\/\/[^\s"'<>)\]]+/gi, HIDDEN);
  if (feedUrl) {
    try {
      const url = new URL(feedUrl);
      for (const secret of [url.pathname + url.search, url.pathname, url.search]) {
        if (secret.length > 1) hidden = hidden.split(secret).join(HIDDEN);
      }
    } catch {
      return hidden;
    }
  }
  return hidden;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Fetches the feed, following a redirect only to another allowed https host. */
export async function fetchFeed(
  network: PluginNetworkCapability,
  feedUrl: string,
  hosts: readonly string[],
): Promise<string> {
  let url = feedUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response;
    try {
      response = await network.request({
        url,
        method: "GET",
        headers: { Accept: "text/calendar, text/plain;q=0.8, */*;q=0.1" },
      });
    } catch (error) {
      throw new Error(`The calendar feed could not be fetched: ${hideAddresses(errorText(error), url)}`);
    }
    const { status } = response;
    if (status >= 200 && status < 300) return response.body;
    if (status < 300 || status >= 400) throw new Error(statusMessage(status));
    const location = Object.entries(response.headers)
      .find(([name]) => name.toLowerCase() === "location")?.[1];
    let target: URL;
    try {
      target = new URL(location ?? "", url);
    } catch {
      throw new Error(`The calendar feed redirects (HTTP ${status}) without a usable address.`);
    }
    if (!location || target.protocol !== "https:" || !hostAllowed(target.hostname, hosts)) {
      throw new Error(
        `The calendar feed redirects to ${location ? target.host : "an unknown address"}, which this plugin may not contact. Use the final https:// address of the feed on a supported host.`,
      );
    }
    target.hash = "";
    url = target.href;
  }
  throw new Error(`The calendar feed redirects more than ${MAX_REDIRECTS} times. Use the final address of the feed.`);
}

function statusMessage(status: number): string {
  if (status === 401 || status === 403) {
    return `The calendar service refused the feed address (HTTP ${status}). Copy the secret iCalendar address again from the sharing settings of your calendar.`;
  }
  if (status === 404 || status === 410) {
    return `The calendar feed was not found (HTTP ${status}). The address may have been reset. Copy the secret iCalendar address again.`;
  }
  if (status === 429) {
    return "The calendar service is limiting requests (HTTP 429). Wait a few minutes, then refresh again.";
  }
  if (status >= 500) {
    return `The calendar service failed (HTTP ${status}). Try again later.`;
  }
  return `The calendar feed answered with HTTP ${status} and no calendar.`;
}
